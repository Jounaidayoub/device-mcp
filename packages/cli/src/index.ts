#!/usr/bin/env node
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, promisify } from "node:util";
import { DaemonAlreadyRunningError, DaemonUnavailableError, daemonStatusSchema, requestDaemon, type DaemonLog, type DaemonStatus } from "@device-mcp/client";
import { z } from "zod";
import manifest from "../package.json" with { type: "json" };
import { readLoginSettings, setAutostart, type AutostartAction } from "./autostart.js";
import {
  daemonChildResume,
  daemonLaunchCommand,
  daemonStatusOrNull,
  ensureDaemon,
  isDaemonChild,
  openBrowser,
  sanitizeErrorMessage,
  sendDaemonSignal,
  setCliEntryUrl,
  stopDaemonAndWait,
  withStoppedDaemonSupport,
} from "./launch.js";
import {
  installWindowsBinary,
  isInstalledWindowsBinary,
  launchInstalledWindowsBinary,
  windowsInstallPath,
} from "./windows-first-run.js";

setCliEntryUrl(import.meta.url);

const usage = `Usage: device-mcp <command> [options]
       device-mcp --version
Commands:
  connect [--gateway-url <url>] [--name <name>] [--no-autostart]
                                                 authorize and connect this device
  start                                          start the background daemon
  stop                                           stop the background daemon
  restart                                        restart the background daemon
  status [--json]                                 show device and daemon status
  logs [--after <sequence>]                       show daemon logs
  disconnect                                     disconnect this device from the gateway
  logout                                         revoke this device and log out
  daemon                                         run the daemon in the foreground
  autostart <enable|disable>                       manage startup at login
Options:
  --gateway-url <url>  gateway URL (default: GATEWAY_URL or configured default)
  --name <name>        device name
  --no-autostart       opt out of automatic login startup setup
  --json               output JSON (also the default when status is redirected)
  -h, --help           show help
  --version            show version`;

const commandValuesSchema = z.object({
  help: z.boolean().optional(),
  "gateway-url": z.string().optional(),
  name: z.string().optional(),
  after: z.string().optional(),
  "no-autostart": z.boolean().optional(),
  json: z.boolean().optional(),
});
const logSequenceSchema = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative());
type CommandValues = z.infer<typeof commandValuesSchema>;

function parseCommand(args: string[], allow: Array<"gateway-url" | "name" | "after" | "no-autostart" | "json"> = []): CommandValues | null {
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = { help: { type: "boolean", short: "h" } };
  for (const key of allow) options[key] = { type: key === "json" || key === "no-autostart" ? "boolean" : "string" };
  const values = commandValuesSchema.parse(parseArgs({ args, options, strict: true, allowPositionals: false }).values);
  if (!values.help) return values;
  console.log(usage);
  return null;
}

function connectInput(values: CommandValues): { gatewayUrl?: string; name?: string } {
  const raw = values["gateway-url"]?.trim() || process.env.GATEWAY_URL?.trim();
  return { ...(raw ? { gatewayUrl: raw.replace(/\/+$/, "") } : {}), ...(values.name !== undefined ? { name: values.name } : {}) };
}

function authorize(details: { verificationUrl: string; userCode: string }): void {
  console.log(`open ${details.verificationUrl}`);
  console.log(`enter user code ${details.userCode}`);
  openBrowser(details.verificationUrl);
}

function printConnected(status: DaemonStatus, suffix = ""): void {
  const id = status.deviceId ?? "unknown";
  if (status.connected) console.log(`connected as ${id}${suffix}`);
  else if (status.registered) console.log(`registered device ${id}`);
  else console.log("device not connected");
}

function formatStatus(status: DaemonStatus): string {
  const lines = [
    `Background daemon: ${status.running ? "Running" : "Stopped"}`,
    `Device authorization: ${status.registered ? "Authorized" : "Not authorized"}`,
    `Gateway connection: ${status.connected ? "Connected" : "Offline"}`,
  ];
  if (status.name) lines.push(`Device name: ${sanitizeErrorMessage(status.name)}`);
  if (status.deviceId) lines.push(`Device ID: ${sanitizeErrorMessage(status.deviceId)}`);
  if (status.gatewayUrl) lines.push(`Gateway: ${sanitizeErrorMessage(status.gatewayUrl)}`);
  if (!status.registered) lines.push("To authorize this device, run: device-mcp connect");
  else if (!status.running) lines.push("To start the daemon, run: device-mcp start");
  else if (!status.connected) lines.push("To connect this device, run: device-mcp connect");
  return lines.join("\n");
}

async function getStatus(): Promise<DaemonStatus> {
  return (await daemonStatusOrNull()) ?? stoppedStatusViaChild();
}

function signals(): { signal: AbortSignal; interrupted: Promise<void>; dispose: () => void } {
  const controller = new AbortController();
  const interrupted = Promise.withResolvers<void>();
  const onSignal = () => {
    controller.abort();
    interrupted.resolve();
  };
  process.on("SIGINT", onSignal).on("SIGTERM", onSignal);
  return { signal: controller.signal, interrupted: interrupted.promise, dispose: () => process.off("SIGINT", onSignal).off("SIGTERM", onSignal) };
}

async function foregroundDaemon(options: { resume: boolean; onEvent?: (event: DaemonLog) => void }) {
  const { runDaemon } = await import("@device-mcp/daemon");
  const controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  ready.promise.catch(() => {});
  const done = runDaemon({ ...options, signal: controller.signal, onReady: () => ready.resolve() });
  done.then(
    () => ready.reject(new Error("daemon stopped before it was ready")),
    ready.reject,
  );
  const stop = () => {
    controller.abort();
    return done.catch(() => {});
  };
  return { ready: ready.promise, done, stop };
}

function settle(promise: Promise<void>): Promise<"done" | { error: unknown }> {
  return promise.then(() => "done" as const, (error: unknown) => ({ error }));
}

async function detachedDaemon(): Promise<void> {
  const { runDaemon } = await import("@device-mcp/daemon");
  let ready = false;
  try {
    await runDaemon({ resume: daemonChildResume(true), onReady: () => { ready = true; sendDaemonSignal({ type: "ready" }); } });
    if (!ready) throw new Error("daemon stopped before it was ready");
  } catch (error) {
    if (!ready) {
      if (error instanceof DaemonAlreadyRunningError) sendDaemonSignal({ type: "already-running" });
      else sendDaemonSignal({ type: "error", message: sanitizeErrorMessage(error) });
    }
    process.exitCode = 1;
  }
}

const execFileAsync = promisify(execFile);
async function stoppedStatusViaChild(): Promise<DaemonStatus> {
  const { command, args } = daemonLaunchCommand();
  let result: { stdout: string };
  try {
    result = await execFileAsync(command, [...args, "daemon", "--stopped-status"], {
      encoding: "utf8",
      timeout: process.platform === "win32" ? 30000 : 5000,
      maxBuffer: 65536,
      windowsHide: true,
    });
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "").trim() : "";
    throw new Error(`stopped status failed: ${sanitizeErrorMessage(stderr || error)}`);
  }
  let value: unknown;
  try { value = JSON.parse(String(result.stdout)); }
  catch { throw new Error("stopped status returned invalid JSON"); }
  const status = daemonStatusSchema.safeParse(value);
  if (!status.success) throw new Error("stopped status returned invalid data");
  return status.data;
}

async function connectCommand(args: string[]): Promise<void> {
  const values = parseCommand(args, ["gateway-url", "name", "no-autostart"]);
  if (!values) return;
  if (values["no-autostart"]) await configureAutostart("skip");
  let requestedApproval = false;
  const connect = async () => {
    await ensureDaemon(false);
    return requestDaemon("connect", connectInput(values), {
      onAuthorization(details) {
        requestedApproval = true;
        console.log("Only approve if you want this device to run tools with your user permissions.");
        if (!values["no-autostart"]) {
          console.log("First setup enables login startup unless you opted out. To turn it off, run: device-mcp autostart disable");
        }
        authorize(details);
      },
    });
  };
  const result = await connect().catch((error: unknown) => {
    if (error instanceof DaemonUnavailableError) return connect();
    throw error;
  });
  printConnected(result.status);
  if (result.firstSetup && requestedApproval && !values["no-autostart"]) {
    try {
      if (await configureAutostart("default")) {
        console.log("Device MCP will start at login. To turn that off, run: device-mcp autostart disable");
      }
    } catch (error) {
      const detail = sanitizeErrorMessage(error);
      if (process.platform === "linux" && /systemctl|user bus|D-Bus|ENOENT/i.test(detail)) {
        console.error(`Could not set up login startup because this Linux session has no working systemd user service manager. The connection is still active. Start it manually after login with: device-mcp start`);
      } else {
        console.error(`Could not set up login startup: ${detail}. To retry, run: device-mcp autostart enable`);
      }
    }
  }
}

async function runCommand(args: string[]): Promise<void> {
  const values = parseCommand(args, ["gateway-url", "name"]);
  if (!values) return;
  const params = connectInput(values);
  const control = signals();
  const failure: { message: string | null } = { message: null };
  const failed = Promise.withResolvers<void>();
  const daemon = await foregroundDaemon({
    resume: false,
    onEvent: (event) => {
      if (event.event === "revoked") failure.message ??= "device was revoked";
      else if (event.event === "connection-failed") failure.message ??= "device connection failed";
      else return;
      failed.resolve();
    },
  });
  try {
    const startup = await Promise.race([settle(daemon.ready), control.interrupted.then(() => "signal" as const)]);
    if (startup === "signal") return await daemon.stop();
    if (typeof startup === "object") throw startup.error;
    let result: { status: DaemonStatus; firstSetup: boolean };
    try {
      result = await requestDaemon("connect", params, { signal: control.signal, onAuthorization: authorize });
    } catch (error) {
      await daemon.stop();
      if (!control.signal.aborted) throw failure.message ? new Error(failure.message) : error;
      return;
    }
    if (failure.message) {
      await daemon.stop();
      throw new Error(failure.message);
    }
    printConnected(result.status, ", ctrl-c to exit");
    const outcome = await Promise.race([
      settle(daemon.done),
      control.interrupted.then(() => "signal" as const),
      failed.promise.then(() => "failure" as const),
    ]);
    if (outcome === "signal") return await daemon.stop();
    await daemon.stop();
    if (outcome === "failure") throw new Error(failure.message ?? "device connection failed");
    if (typeof outcome === "object") throw outcome.error;
  } finally {
    control.dispose();
  }
}

async function daemonCommand(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === "--stopped-status") {
    const { readStoppedStatus } = await import("@device-mcp/daemon");
    return void process.stdout.write(`${JSON.stringify(await readStoppedStatus())}\n`);
  }
  const login = args[0] === "--login";
  if (login) {
    if (process.platform === "win32") {
      if (args.length !== 3 || args[1] !== "--settings" || !args[2]) {
        throw new Error("Windows login startup requires a settings file");
      }
      const { cwd, env } = await readLoginSettings(args[2]);
      process.chdir(cwd);
      Object.assign(process.env, env);
    } else if (args.length !== 1) {
      throw new Error("Unexpected arguments for login startup");
    }
  } else if (!parseCommand(args)) return;
  if (isDaemonChild()) return detachedDaemon();
  const control = signals();
  const daemon = await foregroundDaemon({ resume: true, onEvent: (event) => console.log(`[${event.sequence}] ${event.timestamp} ${event.event}`) });
  try {
    const outcome = await Promise.race([settle(daemon.done), control.interrupted.then(() => "signal" as const)]);
    if (outcome === "signal") await daemon.stop();
    else if (typeof outcome === "object" && !(login && outcome.error instanceof DaemonAlreadyRunningError)) throw outcome.error;
  } finally {
    control.dispose();
  }
}

async function configureAutostart(action: AutostartAction): Promise<boolean> {
  const { daemonConfigDir } = await import("@device-mcp/daemon");
  const launch = daemonLaunchCommand();
  return setAutostart(action, {
    ...launch,
    configDir: daemonConfigDir(),
    cwd: resolve(process.env.DEVICE_MCP_CWD?.trim() || process.cwd()),
  });
}

function logoutCommand(args: string[]): Promise<void> {
  if (!parseCommand(args)) return Promise.resolve();
  return withStoppedDaemonSupport(() => requestDaemon("logout", undefined)).then((result) => {
    if (!result.revokeConfirmed) console.error("server revoke was not confirmed");
    console.log("logged out; device credentials cleared");
  });
}

const commands: Record<string, (args: string[]) => Promise<void>> = {
  connect: connectCommand,
  run: runCommand,
  daemon: daemonCommand,
  logout: logoutCommand,
  revoke: logoutCommand,
  async autostart(args) {
    const help = "Usage: device-mcp autostart enable\n       device-mcp autostart disable [--keep-preference]";
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
      console.log(help);
      return;
    }
    if (args.length === 2 && args[0] === "disable" && args[1] === "--keep-preference") {
      await configureAutostart("disable-keep-preference");
    } else if (args.length === 1 && (args[0] === "enable" || args[0] === "disable")) {
      await configureAutostart(args[0]);
    } else {
      throw new Error(help);
    }
    console.log(args[0] === "enable" ? "autostart enabled" : "autostart disabled");
  },
  async start(args) {
    if (parseCommand(args)) console.log((await ensureDaemon(true)).started ? "daemon started" : "daemon already running");
  },
  async stop(args) {
    if (parseCommand(args)) console.log((await stopDaemonAndWait()) === "stopped" ? "daemon stopped" : "daemon is not running");
  },
  async restart(args) {
    if (!parseCommand(args)) return;
    const previous = await stopDaemonAndWait();
    await ensureDaemon(true);
    console.log(previous === "stopped" ? "daemon restarted" : "daemon started");
  },
  async status(args) {
    const values = parseCommand(args, ["json"]);
    if (!values) return;
    const status = await getStatus();
    console.log(values.json || !process.stdout.isTTY ? JSON.stringify(status) : formatStatus(status));
  },
  async logs(args) {
    const values = parseCommand(args, ["after"]);
    if (!values) return;
    const params: { after?: number } = {};
    if (values.after !== undefined) {
      const after = logSequenceSchema.safeParse(values.after);
      if (!after.success) throw new Error("--after must be a non-negative integer");
      params.after = after.data;
    }
    for (const event of await requestDaemon("logs", params)) console.log(`[${event.sequence}] ${event.timestamp} ${event.event}`);
  },
  async disconnect(args) {
    if (!parseCommand(args)) return;
    await withStoppedDaemonSupport(() => requestDaemon("disconnect", undefined));
    console.log("disconnected");
  },
};

async function promptWindowsConsole(prompt: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(prompt);
  } finally {
    terminal.close();
  }
}

async function windowsFirstRun(executable: string): Promise<void> {
  try {
    const installed = windowsInstallPath();
    if (!(await isInstalledWindowsBinary(executable, installed))) {
      console.log(`Install Device MCP for your Windows user at:\n${installed}`);
      const answer = await promptWindowsConsole("Install and continue to device setup? [y/N] ");
      if (/^y(?:es)?$/i.test(answer.trim())) {
        await installWindowsBinary(executable, installed);
        process.exitCode = await launchInstalledWindowsBinary(installed);
        return;
      }
      console.log("Installation canceled.");
    } else {
      process.chdir(homedir());
      const status = await getStatus();
      if (status.registered) console.log(formatStatus(status));
      else await connectCommand([]);
      console.log(`\nInstalled at: ${installed}`);
      console.log(`To turn off login startup in PowerShell:\n& '${installed.replaceAll("'", "''")}' autostart disable`);
    }
  } catch (error) {
    process.exitCode = 1;
    console.error(`Could not finish Device MCP setup: ${sanitizeErrorMessage(error)}`);
  }
  await promptWindowsConsole("\nPress Enter to close.").catch(() => {});
}

async function main(): Promise<void> {
  if (isDaemonChild()) {
    process.stdout.on("error", () => {});
    process.stderr.on("error", () => {});
  }
  const [command = "", ...args] = process.argv.slice(2);
  if (!command && process.platform === "win32" && process.stdin.isTTY && process.stdout.isTTY && !process.env.CI) {
    const launch = daemonLaunchCommand();
    if (launch.args.length === 0) return windowsFirstRun(launch.command);
  }
  if (!command || command === "--help" || command === "-h" || command === "help") return console.log(usage);
  if (command === "--version") return console.log(manifest.version);
  const run = Object.hasOwn(commands, command) ? commands[command] : undefined;
  if (!run) {
    console.error(usage);
    process.exit(1);
  }
  await run(args);
}

main().catch((error: unknown) => {
  if (isDaemonChild()) sendDaemonSignal({ type: "error", message: sanitizeErrorMessage(error) });
  else console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
