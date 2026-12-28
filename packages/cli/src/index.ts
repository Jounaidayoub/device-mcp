#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { DaemonAlreadyRunningError, DaemonUnavailableError, requestDaemon, type DaemonLog, type DaemonStatus } from "@device-mcp/client";
import manifest from "../package.json" with { type: "json" };
import { readLoginSettings, setAutostart } from "./autostart.js";
import {
  daemonChildResume,
  daemonLaunchCommand,
  daemonStatusOrNull,
  ensureDaemon,
  isDaemonChild,
  openBrowser,
  sanitizeErrorMessage,
  sendDaemonSignal,
  stopDaemonAndWait,
  withStoppedDaemonSupport,
} from "./launch.js";

const usage = `Usage: device-mcp <command> [options]
       device-mcp --version
Commands:
  connect [--gateway-url <url>] [--name <name>]  authorize and connect this device
  start                                          start the background daemon
  stop                                           stop the background daemon
  restart                                        restart the background daemon
  status                                         show daemon status
  logs [--after <sequence>]                      show daemon logs
  disconnect                                     disconnect this device from the gateway
  logout                                         revoke this device and log out
  daemon                                         run the daemon in the foreground
  autostart <enable|disable>                     manage startup at login
Options:
  --gateway-url <url>  gateway URL (default: GATEWAY_URL or configured default)
  --name <name>        device name
  -h, --help           show help
  --version            show version`;

interface CommandValues {
  help?: boolean;
  "gateway-url"?: string;
  name?: string;
  after?: string;
}

function parseCommand(args: string[], allow: Array<"gateway-url" | "name" | "after"> = []): CommandValues | null {
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = { help: { type: "boolean", short: "h" } };
  for (const key of allow) options[key] = { type: "string" };
  const values = parseArgs({ args, options, strict: true, allowPositionals: false }).values as unknown as CommandValues;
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
  const ready = Promise.withResolvers<void>();
  ready.promise.catch(() => {});
  let doneSettled = false;
  const done = runDaemon({ ...options, onReady: () => ready.resolve() });
  done.then(
    () => { doneSettled = true; ready.reject(new Error("daemon stopped before it was ready")); },
    (error: unknown) => { doneSettled = true; ready.reject(error); },
  ).catch(() => {});
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => (stopping ??= (async () => {
    if (!doneSettled) await Promise.race([ready.promise.catch(() => {}), done.catch(() => {})]);
    if (!doneSettled) await requestDaemon("stop", undefined).catch(() => {});
    await done.catch(() => {});
  })());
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
  const s = (value && typeof value === "object" && !Array.isArray(value) ? value : null) as Record<string, unknown> | null;
  const valid = s &&
    Object.keys(s).length === 6 &&
    typeof s.running === "boolean" &&
    typeof s.registered === "boolean" &&
    typeof s.connected === "boolean" &&
    [s.gatewayUrl, s.deviceId, s.name].every((field) => field === null || typeof field === "string");
  if (!valid) throw new Error("stopped status returned invalid data");
  return s as unknown as DaemonStatus;
}

async function connectCommand(args: string[]): Promise<void> {
  const values = parseCommand(args, ["gateway-url", "name"]);
  if (!values) return;
  await ensureDaemon(false);
  const result = await requestDaemon("connect", connectInput(values), { onAuthorization: authorize });
  printConnected(result.status);
  if (result.firstSetup && process.stdin.isTTY && process.stdout.isTTY && !process.env.CI) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await terminal.question("Start Device MCP automatically at login? [y/N] ");
      if (/^y(?:es)?$/i.test(answer.trim())) await configureAutostart(true);
    } catch (error) {
      console.error(`autostart was not enabled: ${sanitizeErrorMessage(error)}`);
    } finally {
      terminal.close();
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

async function configureAutostart(enabled: boolean): Promise<void> {
  const { daemonConfigDir } = await import("@device-mcp/daemon");
  const launch = daemonLaunchCommand();
  await setAutostart(enabled, {
    ...launch,
    configDir: daemonConfigDir(),
    cwd: resolve(process.env.DEVICE_MCP_CWD?.trim() || process.cwd()),
  });
  console.log(enabled ? "autostart enabled" : "autostart disabled");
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
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
      console.log("Usage: device-mcp autostart <enable|disable>");
      return;
    }
    if (args.length !== 1 || (args[0] !== "enable" && args[0] !== "disable")) {
      throw new Error("Usage: device-mcp autostart <enable|disable>");
    }
    await configureAutostart(args[0] === "enable");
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
    if (parseCommand(args)) console.log(JSON.stringify((await daemonStatusOrNull()) ?? (await stoppedStatusViaChild())));
  },
  async logs(args) {
    const values = parseCommand(args, ["after"]);
    if (!values) return;
    const params: { after?: number } = {};
    if (values.after !== undefined) {
      if (!/^\d+$/.test(values.after) || !Number.isSafeInteger(Number(values.after))) throw new Error("--after must be a non-negative integer");
      params.after = Number(values.after);
    }
    for (const event of await requestDaemon("logs", params)) console.log(`[${event.sequence}] ${event.timestamp} ${event.event}`);
  },
  async disconnect(args) {
    if (!parseCommand(args)) return;
    await withStoppedDaemonSupport(() => requestDaemon("disconnect", undefined));
    console.log("disconnected");
  },
};

async function main(): Promise<void> {
  if (isDaemonChild()) {
    process.stdout.on("error", () => {});
    process.stderr.on("error", () => {});
  }
  const [command = "", ...args] = process.argv.slice(2);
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
