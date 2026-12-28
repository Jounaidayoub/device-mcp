import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DaemonUnavailableError, RpcError, requestDaemon, type DaemonStatus } from "@device-mcp/client";

const SIGNAL_PREFIX = "@@device-mcp-daemon@@";
export const DAEMON_CHILD_ENV = "DEVICE_MCP_DAEMON_CHILD";
export const DAEMON_RESUME_ENV = "DEVICE_MCP_DAEMON_RESUME";
export type DaemonChildSignal = { type: "ready" } | { type: "already-running" } | { type: "error"; message: string };

let entryUrl = new URL("./index.js", import.meta.url).href;

export function setCliEntryUrl(url: string): void {
  entryUrl = url;
}

export function isDaemonChild(): boolean {
  return process.env[DAEMON_CHILD_ENV] === "1";
}

export function daemonChildResume(fallback: boolean): boolean {
  const value = process.env[DAEMON_RESUME_ENV];
  return value === "1" ? true : value === "0" ? false : fallback;
}

export function sanitizeErrorMessage(error: unknown): string {
  const line = (error instanceof Error ? error.message : String(error)).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return !line ? "unknown error" : line.length > 400 ? `${line.slice(0, 397)}...` : line;
}

export function sendDaemonSignal(signal: DaemonChildSignal): void {
  try {
    process.stderr.write(`${SIGNAL_PREFIX}${JSON.stringify(signal)}\n`);
  } catch {}
}

function launchDetached(command: string, args: string[], env?: NodeJS.ProcessEnv): void {
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true, ...(env ? { env } : {}) });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

export function openBrowser(url: string): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return;
  if (process.platform === "darwin") return launchDetached("open", [url]);
  if (process.platform === "win32") {
    return launchDetached(
      resolve(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:DEVICE_MCP_OPEN_URL"],
      { ...process.env, DEVICE_MCP_OPEN_URL: url },
    );
  }
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) launchDetached("xdg-open", [url]);
}

export function daemonLaunchCommand(): { command: string; args: string[] } {
  const script = process.argv[1];
  const virtualEntry = /(?:^|[/\\])(?:\$bunfs|~bun)(?:[/\\]|$)/i;
  const virtual = virtualEntry.test(script ?? "") || virtualEntry.test(decodeURI(entryUrl));
  const standalone = process.versions.bun !== undefined && (virtual || !script || !existsSync(script));
  if (standalone) return { command: resolve(process.execPath), args: [] };
  return { command: resolve(process.execPath), args: [fileURLToPath(entryUrl)] };
}

function firstSignal(child: ChildProcess): Promise<DaemonChildSignal> {
  const result = Promise.withResolvers<DaemonChildSignal>();
  const rl = createInterface({ input: child.stderr! });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (error: Error | null, signal?: DaemonChildSignal) => {
    if (timer) clearTimeout(timer);
    rl.close();
    child.off("error", onError).off("close", onClose);
    if (error) result.reject(error);
    else result.resolve(signal!);
  };
  const onError = (error: Error) => finish(error);
  const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
    finish(new Error(`daemon exited during startup (${signal ?? `code ${code ?? "unknown"}`})`));
  rl.on("line", (line) => {
    if (!line.startsWith(SIGNAL_PREFIX)) return;
    try {
      const s = JSON.parse(line.slice(SIGNAL_PREFIX.length)) as { type?: unknown; message?: unknown };
      if (s.type === "ready" || s.type === "already-running") return finish(null, s.type === "ready" ? { type: "ready" } : { type: "already-running" });
      if (s.type === "error" && typeof s.message === "string" && s.message) return finish(null, { type: "error", message: s.message });
    } catch {}
    finish(new Error("invalid daemon readiness"));
  });
  timer = setTimeout(() => finish(new Error("daemon did not become ready in time")), process.platform === "win32" ? 45000 : 15000);
  timer.unref?.();
  child.once("error", onError).once("close", onClose);
  return result.promise;
}

export async function launchDaemon(resume: boolean): Promise<"started" | "already-running"> {
  const { command, args } = daemonLaunchCommand();
  const child = spawn(command, [...args, "daemon"], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, [DAEMON_CHILD_ENV]: "1", [DAEMON_RESUME_ENV]: resume ? "1" : "0" },
    windowsHide: true,
  });
  child.stderr?.on("error", () => {});
  try {
    const signal = await firstSignal(child);
    if (signal.type === "error") throw new Error(signal.message);
    return signal.type === "ready" ? "started" : "already-running";
  } catch (error) {
    try { child.kill("SIGTERM"); } catch {}
    throw error;
  } finally {
    child.stderr?.destroy();
    child.unref();
  }
}

export async function daemonStatusOrNull(): Promise<DaemonStatus | null> {
  try { return await requestDaemon("status", undefined); }
  catch (error) {
    if (error instanceof DaemonUnavailableError || isClosedRequest(error)) return null;
    throw error;
  }
}

function isClosedRequest(error: unknown): boolean {
  return error instanceof RpcError && error.code === -32002;
}

export async function ensureDaemon(resume: boolean): Promise<{ status: DaemonStatus; started: boolean }> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await daemonStatusOrNull();
    if (existing?.running) return { status: existing, started: false };
    if (existing) {
      await waitForStop();
      continue;
    }
    const outcome = await launchDaemon(resume);
    const deadline = Date.now() + (outcome === "started" ? 2000 : 5000);
    while (Date.now() < deadline) {
      const status = await daemonStatusOrNull();
      if (status?.running) return { status, started: outcome === "started" };
      await sleep(50);
    }
  }
  throw new Error("daemon did not stay running");
}

export async function stopDaemonAndWait(): Promise<"stopped" | "not-running"> {
  try { await requestDaemon("stop", undefined); }
  catch (error) {
    if (error instanceof DaemonUnavailableError) return "not-running";
    if (!isClosedRequest(error)) throw error;
  }
  await waitForStop();
  return "stopped";
}

async function waitForStop(): Promise<void> {
  const deadline = Date.now() + (process.platform === "win32" ? 35_000 : 20_000);
  while (Date.now() < deadline) {
    try { if (!(await daemonStatusOrNull())) return; } catch {}
    await sleep(25);
  }
  throw new Error("daemon did not stop in time");
}

export async function withStoppedDaemonSupport<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    if (!(error instanceof DaemonUnavailableError)) throw error;
    await ensureDaemon(false);
    return await action();
  }
}
