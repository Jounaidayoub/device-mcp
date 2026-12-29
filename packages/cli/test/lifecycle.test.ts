import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { DaemonStatus } from "@device-mcp/client";
import { z } from "zod";
import { installWindowsBinary } from "../dist/windows-first-run.js";

const repoRoot = path.resolve(process.cwd(), "../..");
const cliDist = path.join(repoRoot, "packages/cli/dist/index.js");
const binary = process.env.DEVICE_MCP_E2E_BINARY?.trim();
const cliExecutable = binary ? path.resolve(binary) : process.execPath;
const cliPrefix = binary ? [] : [cliDist];
const gatewaySecret = "cli-test-secret-32-characters-long!!";
let baseUrl = "";
const activityPage = z.object({
  events: z.array(z.looseObject({ type: z.string(), deviceId: z.string().optional() })),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface Session {
  token: string;
  cookieHeader?: string;
}

interface TestState {
  runtimeDir: string;
  configDir: string;
}

interface CliResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  output: string;
}

function createState(): TestState {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "dm-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "dm-cfg-"));
  fs.chmodSync(runtimeDir, 0o700);
  fs.chmodSync(configDir, 0o700);
  return { runtimeDir, configDir };
}

function cliEnv(
  state: TestState,
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DEVICE_MCP_RUNTIME_DIR: state.runtimeDir,
    DEVICE_MCP_CONFIG_DIR: state.configDir,
    XDG_CONFIG_HOME: state.configDir,
  };
  for (const key of [
    "GATEWAY_URL",
    "DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES",
    "DEVICE_MCP_SPILL_DIR",
    "DEVICE_MCP_CWD",
    "DEVICE_MCP_PING_INTERVAL_MS",
    "DEVICE_MCP_PONG_TIMEOUT_MS",
    "GATEWAY_SOCKET_STALE_THRESHOLD_MS",
    "DEVICE_MCP_DAEMON_CHILD",
    "DEVICE_MCP_DAEMON_RESUME",
  ]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function credentialPathFor(state: TestState): string {
  return path.join(state.configDir, "credential.json");
}

function socketPathFor(state: TestState): string {
  return path.join(state.runtimeDir, "daemon.sock");
}

function readLog(logPath: string): string {
  return fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
}

function readCredentialRaw(state: TestState): string {
  return fs.readFileSync(credentialPathFor(state), "utf8");
}

function readCredential(state: TestState): Record<string, unknown> {
  return JSON.parse(readCredentialRaw(state)) as Record<string, unknown>;
}

function writeLegacyCredential(
  state: TestState,
  credential: Record<string, unknown>,
): void {
  const target = credentialPathFor(state);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, `${JSON.stringify(credential, null, 2)}\n`, {
    mode: 0o600,
  });
}

async function cleanupState(state: TestState): Promise<void> {
  try {
    runCliCommand(state, ["stop"]);
  } catch {}
  fs.rmSync(state.runtimeDir, { recursive: true, force: true });
  fs.rmSync(state.configDir, { recursive: true, force: true });
}

async function requestJson(
  baseUrl: string,
  route: string,
  init: { method: string; headers?: Record<string, string>; body?: unknown },
  cookieHeader?: string,
): Promise<{ status: number; body: unknown; cookie: string | undefined }> {
  const headers = new Headers(init.headers);
  headers.set("Origin", baseUrl);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  if (cookieHeader) headers.set("Cookie", cookieHeader);
  const response = await fetch(`${baseUrl}${route}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? (JSON.parse(text) as unknown) : null;
  } catch {}
  const setCookies = response.headers.getSetCookie();
  const nextCookie = setCookies
    .map((part) => part.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
  return {
    status: response.status,
    body: parsed,
    cookie: nextCookie || undefined,
  };
}

async function createSession(baseUrl: string): Promise<Session> {
  const email = `cli-${crypto.randomUUID()}@example.com`;
  const password = "Test-Password-123!";
  const signUp = await requestJson(baseUrl, "/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "CLI Test User", email, password },
  });
  const data = signUp.body as { token?: unknown };
  assert.equal(signUp.status, 200);
  assert.equal(typeof data.token, "string");
  return { token: String(data.token), cookieHeader: signUp.cookie };
}

async function approveDeviceCode(
  baseUrl: string,
  session: Session,
  userCode: string,
): Promise<void> {
  const claim = await requestJson(
    baseUrl,
    `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    { method: "GET", headers: { Authorization: `Bearer ${session.token}` } },
    session.cookieHeader,
  );
  assert.equal(claim.status, 200);
  const approve = await requestJson(
    baseUrl,
    "/api/auth/device/approve",
    { method: "POST", body: { userCode } },
    session.cookieHeader,
  );
  assert.equal(approve.status, 200);
}

async function listDevices(
  owner: Session,
): Promise<Array<{ id: string; name?: string; online: boolean }>> {
  const listed = await requestJson(
    baseUrl,
    "/api/devices",
    { method: "GET", headers: { Authorization: `Bearer ${owner.token}` } },
    owner.cookieHeader,
  );
  assert.equal(listed.status, 200);
  assert.ok(Array.isArray(listed.body));
  return listed.body as Array<{ id: string; name?: string; online: boolean }>;
}

async function waitForDeviceOnline(
  owner: Session,
  deviceId: string,
  expected: boolean,
  timeoutMs = 20000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: boolean | undefined;
  while (Date.now() < deadline) {
    try {
      const devices = await listDevices(owner);
      last = devices.find((entry) => entry.id === deviceId)?.online;
      if (last === expected) return;
    } catch {}
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for device ${deviceId} online=${expected} (last ${String(last)})`,
  );
}

async function waitForDeviceAbsent(
  owner: Session,
  deviceId: string,
  timeoutMs = 10000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const devices = await listDevices(owner);
      if (!devices.some((entry) => entry.id === deviceId)) return;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for device ${deviceId} to be revoked`);
}

async function waitForOutput(
  logPath: string,
  pattern: RegExp,
  proc: ChildProcess,
  label: string,
  timeoutMs = 60000,
): Promise<RegExpMatchArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = readLog(logPath);
    const match = text.match(pattern);
    if (match) return match;
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(
        `CLI exited early (${proc.exitCode ?? proc.signalCode}) waiting for ${label}: ${text.slice(-1200)}`,
      );
    }
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for ${label}: ${readLog(logPath).slice(-1200)}`,
  );
}

async function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      proc.off("exit", onExit);
      reject(new Error(`process did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    proc.once("exit", onExit);
  });
}

async function stopProcess(proc: ChildProcess, logFd?: number): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    if (logFd !== undefined) {
      try {
        fs.closeSync(logFd);
      } catch {}
    }
    return;
  }
  proc.kill("SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      if (logFd !== undefined) {
        try {
          fs.closeSync(logFd);
        } catch {}
      }
      return;
    }
    await sleep(100);
  }
  proc.kill("SIGKILL");
  if (logFd !== undefined) {
    try {
      fs.closeSync(logFd);
    } catch {}
  }
}

async function startAuthProcess(
  state: TestState,
  args: string[],
  approveWith: Session | undefined,
  envExtra: Record<string, string | undefined> = {},
): Promise<{
  proc: ChildProcess;
  logPath: string;
  logFd: number;
  deviceId: string;
}> {
  const logPath = path.join(
    state.configDir,
    `cli-${crypto.randomUUID()}.log`,
  );
  const logFd = fs.openSync(logPath, "w", 0o600);
  const proc = spawn(cliExecutable, [...cliPrefix, ...args], {
    cwd: binary ? state.configDir : repoRoot,
    env: cliEnv(state, envExtra),
    stdio: ["ignore", logFd, logFd],
  });
  try {
    const userCodeMatch = await waitForOutput(
      logPath,
      /enter user code ([A-Z0-9]+)|connected as ([0-9a-f-]+)/,
      proc,
      "device code",
      30000,
    );
    let deviceId: string | undefined;
    if (userCodeMatch[1]) {
      assert.ok(approveWith, "device code approval session is required");
      await approveDeviceCode(baseUrl, approveWith, userCodeMatch[1]);
      const connected = await waitForOutput(
        logPath,
        /connected as ([0-9a-f-]+)/,
        proc,
        "connected",
        60000,
      );
      deviceId = connected[1];
    } else {
      deviceId = userCodeMatch[2];
    }
    assert.ok(deviceId);
    return { proc, logPath, logFd, deviceId };
  } catch (error) {
    await stopProcess(proc, logFd);
    throw error;
  }
}

async function runCliProcess(
  state: TestState,
  deviceName: string,
  approveWith?: Session,
): Promise<{
  proc: ChildProcess;
  logPath: string;
  logFd: number;
  deviceId: string;
}> {
  return startAuthProcess(
    state,
    ["run", "--gateway-url", baseUrl, "--name", deviceName],
    approveWith,
    { GATEWAY_URL: baseUrl },
  );
}

async function connectWithApproval(
  state: TestState,
  approveWith: Session,
  args: string[],
  envExtra: Record<string, string | undefined> = {},
): Promise<{ deviceId: string; log: string }> {
  const { proc, logPath, logFd, deviceId } = await startAuthProcess(
    state,
    args,
    approveWith,
    envExtra,
  );
  try {
    await waitForExit(proc, 60000);
    assert.equal(proc.signalCode, null);
    assert.equal(proc.exitCode, 0, readLog(logPath));
    return { deviceId, log: readLog(logPath) };
  } finally {
    await stopProcess(proc, logFd);
  }
}

function runCliCommand(
  state: TestState,
  args: string[],
  envExtra?: Record<string, string | undefined>,
): CliResult {
  const result = spawnSync(cliExecutable, [...cliPrefix, ...args], {
    cwd: binary ? state.configDir : repoRoot,
    env: cliEnv(state, envExtra),
    encoding: "utf8",
    timeout: 30000,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const errorDetail = result.error ? `\n${result.error.message}` : "";
  return {
    status: result.status,
    signal: result.signal,
    stdout,
    stderr,
    output: `${stdout}${stderr}${errorDetail}`,
  };
}

function runCliAsync(
  state: TestState,
  args: string[],
  envExtra?: Record<string, string | undefined>,
  timeoutMs = 30000,
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cliExecutable, [...cliPrefix, ...args], {
      cwd: binary ? state.configDir : repoRoot,
      env: cliEnv(state, envExtra),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`CLI ${args.join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (status, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status,
        signal,
        stdout,
        stderr,
        output: `${stdout}${stderr}`,
      });
    });
  });
}

function command(state: TestState, ...args: string[]): string {
  const result = runCliCommand(state, args);
  assert.equal(result.status, 0, result.output);
  return result.stdout;
}

function readStatus(state: TestState): DaemonStatus {
  return JSON.parse(command(state, "status", "--json")) as DaemonStatus;
}

async function waitForStatus(
  state: TestState,
  predicate: (status: DaemonStatus) => boolean,
  label: string,
  timeoutMs = 20000,
): Promise<DaemonStatus> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const result = runCliCommand(state, ["status"]);
    last = result.output;
    if (result.status === 0) {
      try {
        const status = JSON.parse(result.stdout.trim()) as DaemonStatus;
        if (predicate(status)) return status;
      } catch {}
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}: ${last}`);
}

it("prints the CLI package version without starting a host", () => {
  const manifest = JSON.parse(
    fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  const result = spawnSync(process.execPath, [cliDist, "--version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), manifest.version);
});

it("keeps redirected status identical to explicit JSON without starting the daemon", async () => {
  const state = createState();
  try {
    const explicit = command(state, "status", "--json");
    assert.equal(command(state, "status"), explicit);
    assert.deepEqual(JSON.parse(explicit), {
      running: false,
      registered: false,
      connected: false,
      deviceId: null,
      gatewayUrl: null,
      name: null,
    });
    assert.equal(fs.existsSync(socketPathFor(state)), false);
  } finally {
    fs.rmSync(state.runtimeDir, { recursive: true, force: true });
    fs.rmSync(state.configDir, { recursive: true, force: true });
  }
});

it("stages just the executable for Windows first-run installation", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "dm-cli-install-"));
  const directory = path.join(parent, "device-mcp");
  const destination = path.join(directory, "device-mcp.exe");
  try {
    await installWindowsBinary(cliExecutable, destination);
    assert.deepEqual(fs.readdirSync(directory), ["device-mcp.exe"]);
    assert.equal(fs.statSync(destination).size, fs.statSync(cliExecutable).size);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

describe("CLI lifecycle with a local Worker", () => {
  let worker: ChildProcess | null = null;
  let workerLogPath = "";
  let workerLogFd: number | null = null;
  let persistDir = "";

  before(async () => {
    persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-wrangler-"));
    const migrated = spawnSync(
      "pnpm",
      [
        "--filter",
        "@device-mcp/gateway",
        "exec",
        "wrangler",
        "d1",
        "migrations",
        "apply",
        "device-mcp-gateway",
        "--local",
        "--persist-to",
        persistDir,
      ],
      { cwd: repoRoot, timeout: 90000, encoding: "utf8" },
    );
    assert.equal(migrated.status, 0, String(migrated.stdout).slice(-1200));
    const port = await freePort();
    baseUrl = `http://localhost:${port}`;
    workerLogPath = path.join(
      os.tmpdir(),
      `device-mcp-worker-${crypto.randomUUID()}.log`,
    );
    workerLogFd = fs.openSync(workerLogPath, "w", 0o600);
    worker = spawn(
      "pnpm",
      [
        "--filter",
        "@device-mcp/gateway",
        "exec",
        "wrangler",
        "dev",
        "--local",
        "--port",
        String(port),
        "--persist-to",
        persistDir,
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, BETTER_AUTH_SECRET: gatewaySecret },
        stdio: ["ignore", workerLogFd, workerLogFd],
      },
    );
    const deadline = Date.now() + 45000;
    for (;;) {
      if (Date.now() > deadline) {
        throw new Error(
          `Worker did not become ready: ${readLog(workerLogPath).slice(-2000)}`,
        );
      }
      if (worker.exitCode !== null) {
        throw new Error(
          `Worker exited early with code ${worker.exitCode}: ${readLog(workerLogPath).slice(-2000)}`,
        );
      }
      try {
        const response = await fetch(`${baseUrl}/health`);
        if (response.ok) break;
      } catch {}
      await sleep(400);
    }
  });

  after(async () => {
    if (worker && worker.exitCode === null) {
      worker.kill("SIGTERM");
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (worker.exitCode !== null) break;
        await sleep(100);
      }
      if (worker.exitCode === null) worker.kill("SIGKILL");
    }
    if (workerLogFd !== null) {
      try {
        fs.closeSync(workerLogFd);
      } catch {}
    }
    if (persistDir) {
      fs.rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("device code registers, connects, and stores no session token", async () => {
    const state = createState();
    try {
      const approver = await createSession(baseUrl);
      const { proc, logPath, logFd, deviceId } = await runCliProcess(
        state,
        "cli-host",
        approver,
      );
      try {
        const log = readLog(logPath);
        assert.match(log, /open http:\/\/localhost:\d+\/device\?user_code=[A-Z0-9]+/);
        assert.match(log, /enter user code [A-Z0-9]+/);
        assert.match(
          log,
          new RegExp(`connected as ${deviceId}, ctrl-c to exit`),
        );
        const raw = readCredentialRaw(state);
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        assert.equal(parsed.deviceId, deviceId);
        assert.equal(typeof parsed.deviceToken, "string");
        assert.equal(parsed.gatewayUrl, baseUrl);
        assert.equal("sessionToken" in parsed, false);
        assert.equal(raw.includes("sessionToken"), false);
        const listed = await listDevices(approver);
        assert.equal(
          listed.find((entry) => entry.id === deviceId)?.online,
          true,
        );
      } finally {
        await stopProcess(proc, logFd);
      }
      assert.equal(proc.exitCode, 0);
      const stopped = readStatus(state);
      assert.equal(stopped.running, false);
      assert.equal(stopped.registered, true);
      assert.equal(stopped.connected, false);
      assert.equal(stopped.deviceId, deviceId);
      assert.equal(stopped.gatewayUrl, baseUrl);
    } finally {
      await cleanupState(state);
    }
  });

  it("exits cleanly on SIGINT", async () => {
    const state = createState();
    try {
      const approver = await createSession(baseUrl);
      const { proc, logFd } = await runCliProcess(
        state,
        "cli-signal-host",
        approver,
      );
      try {
        proc.kill("SIGINT");
        await waitForExit(proc, 10_000);
        assert.equal(proc.signalCode, null);
        assert.equal(proc.exitCode, 0);
      } finally {
        await stopProcess(proc, logFd);
      }
    } finally {
      await cleanupState(state);
    }
  });

  it("starts exclusively, reuses clients, and survives client exit", async () => {
    const state = createState();
    try {
      const owner = await createSession(baseUrl);
      const stopped = readStatus(state);
      assert.equal(stopped.running, false);
      assert.equal(stopped.registered, false);
      assert.equal(stopped.connected, false);
      assert.equal(fs.existsSync(socketPathFor(state)), false);
      for (const start of await Promise.all([
        runCliAsync(state, ["start"]),
        runCliAsync(state, ["start"]),
      ])) {
        assert.equal(start.status, 0, start.output);
      }
      const idle = readStatus(state);
      assert.equal(idle.running, true);
      assert.equal(idle.registered, false);
      assert.equal(idle.connected, false);
      assert.equal(fs.existsSync(credentialPathFor(state)), false);
      command(state, "start");
      if (process.platform === "linux") {
        command(state, "autostart", "disable", "--keep-preference");
        assert.equal(fs.existsSync(path.join(state.configDir, "autostart-preference")), false);
        command(state, "autostart", "disable");
      }

      const connected = await connectWithApproval(state, owner, [
        "connect",
        ...(process.platform === "linux" ? [] : ["--no-autostart"]),
        "--gateway-url",
        baseUrl,
        "--name",
        "daemon-host",
      ]);
      assert.match(connected.log, /open http:\/\/localhost:\d+\//);
      assert.match(connected.log, /enter user code [A-Z0-9]+/);
      assert.equal(fs.readFileSync(path.join(state.configDir, "autostart-preference"), "utf8"), "disabled\n");
      assert.doesNotMatch(connected.log, /Could not set up login startup|Device MCP will start at login/);
      assert.match(
        connected.log,
        new RegExp(`connected as ${connected.deviceId}`),
      );
      const credentialBefore = readCredentialRaw(state);
      const parsedCredential = readCredential(state);
      assert.equal(parsedCredential.deviceId, connected.deviceId);
      assert.equal(typeof parsedCredential.deviceToken, "string");
      assert.equal(parsedCredential.gatewayUrl, baseUrl);
      const active = await waitForStatus(
        state,
        (status) => status.running && status.registered && status.connected,
        "connected daemon",
      );
      assert.equal(active.gatewayUrl, baseUrl);
      assert.equal(active.deviceId, connected.deviceId);
      assert.equal(active.name, "daemon-host");
      await waitForDeviceOnline(owner, connected.deviceId, true);
      const clients = await Promise.all(
        Array.from({ length: 3 }, () => runCliAsync(state, ["connect"])),
      );
      for (const client of clients) {
        assert.equal(client.status, 0, client.output);
        assert.match(
          client.output,
          new RegExp(`connected as ${connected.deviceId}`),
        );
        assert.doesNotMatch(client.output, /enter user code/);
      }
      const [logResult, ...statuses] = await Promise.all([
        runCliAsync(state, ["logs"]),
        ...Array.from({ length: 3 }, () => runCliAsync(state, ["status"])),
      ]);
      for (const statusResult of statuses) {
        assert.equal(statusResult.status, 0, statusResult.output);
        const status = JSON.parse(statusResult.stdout.trim()) as DaemonStatus;
        assert.equal(status.running, true);
        assert.equal(status.registered, true);
        assert.equal(status.connected, true);
        assert.equal(status.deviceId, connected.deviceId);
        assert.equal(status.gatewayUrl, baseUrl);
      }
      assert.equal(logResult.status, 0, logResult.output);
      assert.equal(
        logResult.output.includes(String(parsedCredential.deviceToken)),
        false,
      );
      assert.equal(logResult.output.includes(owner.token), false);
      assert.match(logResult.output, /gateway\.connected/);
      assert.equal(readCredentialRaw(state), credentialBefore);
      const devices = await listDevices(owner);
      assert.equal(devices.length, 1);
      assert.equal(devices[0]?.id, connected.deviceId);
      assert.equal(devices[0]?.online, true);
      const deadline = Date.now() + 5_000;
      let eventTypes: string[] = [];
      while (Date.now() < deadline) {
        const history = await requestJson(
          baseUrl,
          "/api/activity",
          { method: "GET", headers: { Authorization: `Bearer ${owner.token}` } },
          owner.cookieHeader,
        );
        assert.equal(history.status, 200);
        const { events } = activityPage.parse(history.body);
        assert.equal(JSON.stringify(events).includes(String(parsedCredential.deviceToken)), false);
        eventTypes = events.filter((event) => event.deviceId === connected.deviceId).map((event) => event.type);
        if (eventTypes.includes("device.registered") && eventTypes.includes("device.connected")) break;
        await sleep(50);
      }
      assert.ok(eventTypes.includes("device.registered"));
      assert.ok(eventTypes.includes("device.connected"));
    } finally {
      await cleanupState(state);
    }
  });

  it("preserves credentials and desired state across stop, restart, and disconnect", async () => {
    const state = createState();
    try {
      const owner = await createSession(baseUrl);
      const connected = await connectWithApproval(state, owner, [
        "connect",
        "--no-autostart",
        "--gateway-url",
        baseUrl,
        "--name",
        "lifecycle-host",
      ]);
      assert.equal(fs.readFileSync(path.join(state.configDir, "autostart-preference"), "utf8"), "disabled\n");
      await waitForStatus(
        state,
        (status) => status.running && status.registered && status.connected,
        "initial connection",
      );
      await waitForDeviceOnline(owner, connected.deviceId, true);
      const credentialBefore = readCredentialRaw(state);

      command(state, "stop");
      const stopped = readStatus(state);
      assert.equal(stopped.running, false);
      assert.equal(stopped.registered, true);
      assert.equal(stopped.connected, false);
      assert.equal(stopped.gatewayUrl, baseUrl);
      assert.equal(stopped.deviceId, connected.deviceId);
      assert.equal(stopped.name, "lifecycle-host");
      assert.equal(readCredentialRaw(state), credentialBefore);
      await waitForDeviceOnline(owner, connected.deviceId, false);

      for (const action of ["start", "restart"]) {
        command(state, action);
        const resumed = await waitForStatus(
          state,
          (status) => status.running && status.registered && status.connected,
          `connection after ${action}`,
        );
        assert.equal(resumed.deviceId, connected.deviceId);
        assert.equal(resumed.gatewayUrl, baseUrl);
        await waitForDeviceOnline(owner, connected.deviceId, true);
      }

      command(state, "disconnect");
      const disconnected = readStatus(state);
      assert.equal(disconnected.running, true);
      assert.equal(disconnected.registered, true);
      assert.equal(disconnected.connected, false);
      assert.equal(disconnected.deviceId, connected.deviceId);
      await waitForDeviceOnline(owner, connected.deviceId, false);

      command(state, "restart");
      await sleep(500);
      assert.deepEqual(readStatus(state), disconnected);
      await waitForDeviceOnline(owner, connected.deviceId, false);

      const reconnectResult = runCliCommand(state, ["connect"]);
      assert.equal(reconnectResult.status, 0, reconnectResult.output);
      assert.match(
        reconnectResult.output,
        new RegExp(`connected as ${connected.deviceId}`),
      );
      assert.doesNotMatch(reconnectResult.output, /enter user code/);
      await waitForStatus(
        state,
        (status) => status.running && status.connected,
        "reconnected daemon",
      );
      assert.equal(readCredential(state).deviceToken, JSON.parse(credentialBefore).deviceToken);
      await waitForDeviceOnline(owner, connected.deviceId, true);
    } finally {
      await cleanupState(state);
    }
  });

  it("revokes the device and clears local credentials for logout and revoke", async () => {
    const owner = await createSession(baseUrl);
    for (const command of ["logout", "revoke"] as const) {
      const state = createState();
      try {
        const connected = await connectWithApproval(state, owner, [
          "connect",
          "--no-autostart",
          "--gateway-url",
          baseUrl,
          "--name",
          `host-${command}`,
        ]);
        if (command === "revoke") {
          const stopped = runCliCommand(state, ["stop"]);
          assert.equal(stopped.status, 0, stopped.output);
          const stoppedStatus = readStatus(state);
          assert.equal(stoppedStatus.running, false);
          assert.equal(stoppedStatus.registered, true);
        }
        const result = runCliCommand(state, [command]);
        assert.equal(result.status, 0, result.output);
        assert.match(result.output, /logged out; device credentials cleared/);
        assert.doesNotMatch(result.output, /server revoke was not confirmed/);
        const cleared = readCredential(state);
        assert.equal(cleared.deviceId, undefined);
        assert.equal(cleared.deviceToken, undefined);
        assert.equal(cleared.gatewayUrl, baseUrl);
        assert.equal("sessionToken" in cleared, false);
        await waitForDeviceAbsent(owner, connected.deviceId);
        const listed = await listDevices(owner);
        assert.equal(
          listed.some((entry) => entry.id === connected.deviceId),
          false,
        );
        const status = readStatus(state);
        assert.equal(status.registered, false);
        assert.equal(status.connected, false);
        assert.equal(status.gatewayUrl, baseUrl);
      } finally {
        await cleanupState(state);
      }
    }
  });

  it("clears revoked credentials on daemon startup and re-registers", async () => {
    const state = createState();
    try {
      const owner = await createSession(baseUrl);
      const connected = await connectWithApproval(state, owner, [
        "connect",
        "--no-autostart",
        "--gateway-url",
        baseUrl,
        "--name",
        "revoked-host",
      ]);
      await waitForStatus(
        state,
        (status) => status.running && status.registered && status.connected,
        "initial revoked-test connection",
      );
      const oldCredential = readCredential(state);
      const oldToken = oldCredential.deviceToken;
      assert.equal(typeof oldToken, "string");
      const stopped = runCliCommand(state, ["stop"]);
      assert.equal(stopped.status, 0, stopped.output);
      const revoked = await requestJson(
        baseUrl,
        `/api/devices/${connected.deviceId}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${owner.token}` } },
        owner.cookieHeader,
      );
      assert.equal(revoked.status, 204);
      const started = runCliCommand(state, ["start"]);
      assert.equal(started.status, 0, started.output);
      const clearedStatus = await waitForStatus(
        state,
        (status) =>
          status.running && !status.registered && !status.connected,
        "cleared revoked credential",
      );
      assert.equal(clearedStatus.gatewayUrl, baseUrl);
      assert.equal(clearedStatus.deviceId, null);
      const cleared = readCredential(state);
      assert.equal(cleared.deviceId, undefined);
      assert.equal(cleared.deviceToken, undefined);
      assert.equal(cleared.gatewayUrl, baseUrl);
      const clearedRaw = readCredentialRaw(state);
      assert.equal(clearedRaw.includes(String(oldToken)), false);
      assert.equal("sessionToken" in cleared, false);

      const approver = await createSession(baseUrl);
      const reconnected = await connectWithApproval(state, approver, [
        "connect",
        "--name",
        "revoked-host",
      ]);
      assert.notEqual(reconnected.deviceId, connected.deviceId);
      assert.match(
        reconnected.log,
        new RegExp(`connected as ${reconnected.deviceId}`),
      );
      const registered = await waitForStatus(
        state,
        (status) => status.running && status.registered && status.connected,
        "re-registered connection",
      );
      assert.equal(registered.deviceId, reconnected.deviceId);
      assert.equal(registered.gatewayUrl, baseUrl);
      assert.equal(registered.name, "revoked-host");
      const raw = readCredentialRaw(state);
      assert.equal(raw.includes("sessionToken"), false);
      assert.equal(raw.includes(String(oldToken)), false);
      await waitForDeviceOnline(approver, reconnected.deviceId, true);
    } finally {
      await cleanupState(state);
    }
  });

  it("migrates a legacy session token only when the daemon starts", async () => {
    const state = createState();
    try {
      const owner = await createSession(baseUrl);
      const registered = await requestJson(
        baseUrl,
        "/api/devices/register",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${owner.token}` },
          body: { name: "legacy-host", platform: "linux" },
        },
        owner.cookieHeader,
      );
      assert.equal(registered.status, 201);
      const device = registered.body as { id: string; token: string };
      writeLegacyCredential(state, {
        gatewayUrl: baseUrl,
        deviceId: device.id,
        deviceToken: device.token,
        deviceName: "legacy-host",
        platform: "linux",
        sessionToken: owner.token,
      });
      const seededRaw = readCredentialRaw(state);
      const seeded = JSON.parse(seededRaw) as Record<string, unknown>;
      assert.equal(seeded.sessionToken, owner.token);

      const stopped = runCliCommand(state, ["status"]);
      assert.equal(stopped.status, 0, stopped.output);
      const stoppedStatus = JSON.parse(stopped.stdout.trim()) as DaemonStatus;
      assert.equal(stoppedStatus.running, false);
      assert.equal(stoppedStatus.registered, true);
      assert.equal(stoppedStatus.connected, false);
      assert.equal(stoppedStatus.gatewayUrl, baseUrl);
      assert.equal(stoppedStatus.deviceId, device.id);
      assert.equal(stoppedStatus.name, "legacy-host");
      const rawAfterStoppedStatus = readCredentialRaw(state);
      assert.equal(
        rawAfterStoppedStatus === seededRaw,
        true,
        "stopped status must not rewrite the credential",
      );
      assert.equal(fs.existsSync(socketPathFor(state)), false);

      const started = runCliCommand(state, ["start"]);
      assert.equal(started.status, 0, started.output);
      const migratedStatus = await waitForStatus(
        state,
        (status) => status.running && status.registered && status.connected,
        "migrated legacy connection",
      );
      assert.equal(migratedStatus.gatewayUrl, baseUrl);
      assert.equal(migratedStatus.deviceId, device.id);
      assert.equal(migratedStatus.name, "legacy-host");
      await waitForDeviceOnline(owner, device.id, true);
      const migratedRaw = readCredentialRaw(state);
      const migrated = JSON.parse(migratedRaw) as Record<string, unknown>;
      assert.equal("sessionToken" in migrated, false);
      assert.equal(migratedRaw.includes("sessionToken"), false);
      assert.equal(migratedRaw.includes(owner.token), false);
      assert.equal(migrated.deviceId, device.id);
      assert.equal(migrated.deviceToken === device.token, true);
      assert.equal(migrated.gatewayUrl, baseUrl);
    } finally {
      await cleanupState(state);
    }
  });

  it("pins a self-hosted gateway URL across restart and rejects switching", async () => {
    const state = createState();
    try {
      const owner = await createSession(baseUrl);
      const { deviceId } = await connectWithApproval(state, owner, [
        "connect", "--no-autostart", "--name", "selfhost-host",
      ], { GATEWAY_URL: baseUrl });
      command(state, "restart");
      const pinned = await waitForStatus(
        state,
        (status) => status.running && status.connected,
        "pinned self-host reconnect",
      );
      assert.equal(pinned.gatewayUrl, baseUrl);
      assert.equal(pinned.deviceId, deviceId);

      const otherGateway = `http://localhost:${await freePort()}`;
      const explicit = runCliCommand(state, ["connect", "--gateway-url", baseUrl], { GATEWAY_URL: otherGateway });
      assert.equal(explicit.status, 0, explicit.output);
      const attempted = runCliCommand(state, ["connect", "--gateway-url", otherGateway]);
      assert.notEqual(attempted.status, 0, attempted.output);
      assert.deepEqual(readStatus(state), pinned);
      await waitForDeviceOnline(owner, deviceId, true);
    } finally {
      await cleanupState(state);
    }
  });

  it(
    "recovers from a crashed foreground daemon and stale POSIX endpoint",
    { skip: process.platform === "win32" },
    async () => {
      const state = createState();
      let logFd: number | undefined;
      let proc: ChildProcess | undefined;
      try {
        const logPath = path.join(state.configDir, "daemon.log");
        logFd = fs.openSync(logPath, "w", 0o600);
        proc = spawn(cliExecutable, [...cliPrefix, "daemon"], {
          cwd: binary ? state.configDir : repoRoot,
          env: cliEnv(state),
          stdio: ["ignore", logFd, logFd],
        });
        const ready = await waitForStatus(
          state,
          (status) =>
            status.running && !status.registered && !status.connected,
          "foreground daemon ready",
          15000,
        );
        assert.equal(ready.running, true);
        assert.equal(fs.existsSync(socketPathFor(state)), true);
        assert.equal(fs.lstatSync(socketPathFor(state)).isSocket(), true);
        assert.equal(typeof proc.pid, "number");
        proc.kill("SIGKILL");
        await waitForExit(proc, 5000);
        assert.equal(proc.signalCode, "SIGKILL");
        assert.equal(proc.exitCode, null);
        fs.closeSync(logFd);
        logFd = undefined;
        assert.equal(fs.existsSync(socketPathFor(state)), true);
        assert.equal(fs.lstatSync(socketPathFor(state)).isSocket(), true);

        const stopped = runCliCommand(state, ["status"]);
        assert.equal(stopped.status, 0, stopped.output);
        const stoppedStatus = JSON.parse(stopped.stdout.trim()) as DaemonStatus;
        assert.equal(stoppedStatus.running, false);
        assert.equal(stoppedStatus.registered, false);
        assert.equal(stoppedStatus.connected, false);
        assert.equal(fs.existsSync(socketPathFor(state)), true);

        const restarted = runCliCommand(state, ["start"]);
        assert.equal(restarted.status, 0, restarted.output);
        assert.match(restarted.output, /daemon started/);
        const recovered = await waitForStatus(
          state,
          (status) => status.running,
          "recovered daemon",
        );
        assert.equal(recovered.running, true);
        const finalStop = runCliCommand(state, ["stop"]);
        assert.equal(finalStop.status, 0, finalStop.output);
        assert.match(finalStop.output, /daemon stopped/);
      } finally {
        if (proc && proc.exitCode === null && proc.signalCode === null) {
          await stopProcess(proc, logFd);
        } else if (logFd !== undefined) {
          try {
            fs.closeSync(logFd);
          } catch {}
        }
        await cleanupState(state);
      }
    },
  );

});
