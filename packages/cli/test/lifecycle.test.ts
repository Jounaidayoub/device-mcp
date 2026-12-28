import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  defaultGatewayUrl,
  gatewayUrlFromEnv,
  resolveGatewayUrl,
} from "../dist/config.js";

const repoRoot = path.resolve(process.cwd(), "../..");
const cliDist = path.join(repoRoot, "packages/cli/dist/index.js");
const gatewaySecret = "cli-test-secret-32-characters-long!!";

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

async function waitForOutput(
  logPath: string,
  pattern: RegExp,
  proc: ChildProcess,
  label: string,
  timeoutMs = 60000,
): Promise<RegExpMatchArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
    const match = text.match(pattern);
    if (match) return match;
    if (proc.exitCode !== null) {
      throw new Error(
        `CLI exited early (${proc.exitCode}) waiting for ${label}: ${text.slice(-1200)}`,
      );
    }
    await sleep(150);
  }
  const text = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  throw new Error(`Timed out waiting for ${label}: ${text.slice(-1200)}`);
}

async function runCliProcess(
  baseUrl: string,
  configHome: string,
  deviceName: string,
  approveWith?: Session,
): Promise<{ proc: ChildProcess; logPath: string; logFd: number; deviceId: string }> {
  const logPath = path.join(os.tmpdir(), `device-mcp-cli-${crypto.randomUUID()}.log`);
  const logFd = fs.openSync(logPath, "w", 0o600);
  const proc = spawn(
    process.execPath,
    [cliDist, "run", "--gateway-url", baseUrl, "--name", deviceName],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        GATEWAY_URL: baseUrl,
        XDG_CONFIG_HOME: configHome,
      },
      stdio: ["ignore", logFd, logFd],
    },
  );
  let deviceId: string | undefined;
  const userCodeMatch = await waitForOutput(
    logPath,
    /enter user code ([A-Z0-9]+)|connected as ([0-9a-f-]+)/,
    proc,
    "device code",
    30000,
  );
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

function credentialPathFor(configHome: string): string {
  return path.join(configHome, "device-mcp", "credential.json");
}

async function seedCredential(
  configHome: string,
  credential: Record<string, unknown>,
): Promise<void> {
  const target = credentialPathFor(configHome);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, `${JSON.stringify(credential, null, 2)}\n`, {
    mode: 0o600,
  });
}

async function readCredentialRaw(configHome: string): Promise<string> {
  return fs.readFileSync(credentialPathFor(configHome), "utf8");
}

function runCliCommand(
  configHome: string,
  args: string[],
  envExtra?: Record<string, string | undefined>,
): { status: number | null; output: string } {
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(envExtra ?? {})) {
    if (value !== undefined) extra[key] = value;
  }
  const env: Record<string, string> = { ...process.env, XDG_CONFIG_HOME: configHome };
  for (const key of Object.keys(envExtra ?? {})) {
    if ((envExtra ?? {})[key] === undefined) delete env[key];
  }
  const result = spawnSync(process.execPath, [cliDist, ...args], {
    cwd: repoRoot,
    env: { ...env, ...extra },
    encoding: "utf8",
    timeout: 20000,
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

describe("CLI lifecycle with a local Worker", () => {
  let worker: ChildProcess | null = null;
  let workerLogPath = "";
  let workerLogFd: number | null = null;
  let persistDir = "";
  let baseUrl = "";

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
    workerLogPath = path.join(os.tmpdir(), `device-mcp-worker-${crypto.randomUUID()}.log`);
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
        "--var",
        `BETTER_AUTH_SECRET=${gatewaySecret}`,
        "--persist-to",
        persistDir,
      ],
      { cwd: repoRoot, stdio: ["ignore", workerLogFd, workerLogFd] },
    );
    const deadline = Date.now() + 45000;
    for (;;) {
      if (Date.now() > deadline) {
        const output = fs.existsSync(workerLogPath)
          ? fs.readFileSync(workerLogPath, "utf8").slice(-2000)
          : "";
        throw new Error(`Worker did not become ready: ${output}`);
      }
      if (worker.exitCode !== null) {
        const output = fs.existsSync(workerLogPath)
          ? fs.readFileSync(workerLogPath, "utf8").slice(-2000)
          : "";
        throw new Error(
          `Worker exited early with code ${worker.exitCode}: ${output}`,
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
    const configHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "device-mcp-cli-"),
    );
    const approver = await createSession(baseUrl);
    const { proc, logFd, deviceId } = await runCliProcess(
      baseUrl,
      configHome,
      "cli-host",
      approver,
    );
    try {
      const raw = await readCredentialRaw(configHome);
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      assert.equal(parsed.deviceId, deviceId);
      assert.equal(typeof parsed.deviceToken, "string");
      assert.equal("sessionToken" in parsed, false);
      assert.equal(raw.includes("sessionToken"), false);
      const listed = await requestJson(
        baseUrl,
        "/devices",
        { method: "GET", headers: { Authorization: `Bearer ${approver.token}` } },
        approver.cookieHeader,
      );
      const devices = listed.body as Array<{ id: string; online: boolean }>;
      assert.equal(
        devices.find((entry) => entry.id === deviceId)?.online,
        true,
      );
    } finally {
      await stopProcess(proc, logFd);
      fs.rmSync(configHome, { recursive: true, force: true });
    }
    assert.equal(proc.exitCode, 0);
  });

  it("exits cleanly on repeated SIGINT", async () => {
    const configHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "device-mcp-cli-"),
    );
    const approver = await createSession(baseUrl);
    const { proc, logFd } = await runCliProcess(
      baseUrl,
      configHome,
      "cli-signal-host",
      approver,
    );
    try {
      proc.kill("SIGINT");
      await sleep(10);
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGINT");
      }
      await waitForExit(proc, 10_000);
    } finally {
      await stopProcess(proc, logFd);
      fs.rmSync(configHome, { recursive: true, force: true });
    }
    assert.equal(proc.signalCode, null);
    assert.equal(proc.exitCode, 0);
  });

  it("revoked credential exits 1, clears, and re-registers", async () => {
    const configHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "device-mcp-cli-"),
    );
    const owner = await createSession(baseUrl);
    const registered = await requestJson(
      baseUrl,
      "/devices/register",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${owner.token}` },
        body: { name: "revoked-host", platform: "linux" },
      },
      owner.cookieHeader,
    );
    assert.equal(registered.status, 201);
    const device = registered.body as { id: string; token: string };
    await seedCredential(configHome, {
      gatewayUrl: baseUrl,
      deviceId: device.id,
      deviceToken: device.token,
      deviceName: "revoked-host",
      platform: "linux",
    });
    const revoked = await requestJson(
      baseUrl,
      `/devices/${device.id}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${owner.token}` } },
      owner.cookieHeader,
    );
    assert.equal(revoked.status, 204);
    const logPath = path.join(
      os.tmpdir(),
      `device-mcp-cli-${crypto.randomUUID()}.log`,
    );
    const logFd = fs.openSync(logPath, "w", 0o600);
    const exited = await new Promise<number>((resolve, reject) => {
      const proc = spawn(
        process.execPath,
        [cliDist, "run", "--gateway-url", baseUrl, "--name", "revoked-host"],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            GATEWAY_URL: baseUrl,
            XDG_CONFIG_HOME: configHome,
          },
          stdio: ["ignore", logFd, logFd],
        },
      );
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        reject(new Error("revoked CLI did not exit"));
      }, 30000);
      proc.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code ?? -1);
      });
    });
    fs.closeSync(logFd);
    assert.equal(exited, 1);
    const cleared = JSON.parse(await readCredentialRaw(configHome)) as Record<
      string,
      unknown
    >;
    assert.equal(cleared.deviceId, undefined);
    assert.equal(cleared.deviceToken, undefined);
    const approver = await createSession(baseUrl);
    const reRegistered = await runCliProcess(
      baseUrl,
      configHome,
      "revoked-host",
      approver,
    );
    try {
      assert.notEqual(reRegistered.deviceId, device.id);
      const raw = await readCredentialRaw(configHome);
      assert.equal(raw.includes("sessionToken"), false);
    } finally {
      await stopProcess(reRegistered.proc, reRegistered.logFd);
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  });

  it("revoke and logout self-revoke and clear", async () => {
    for (const command of ["revoke", "logout"] as const) {
      const configHome = fs.mkdtempSync(
        path.join(os.tmpdir(), "device-mcp-cli-"),
      );
      const owner = await createSession(baseUrl);
      const registered = await requestJson(
        baseUrl,
        "/devices/register",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${owner.token}` },
          body: { name: `host-${command}`, platform: "linux" },
        },
        owner.cookieHeader,
      );
      assert.equal(registered.status, 201);
      const device = registered.body as { id: string; token: string };
      await seedCredential(configHome, {
        gatewayUrl: baseUrl,
        deviceId: device.id,
        deviceToken: device.token,
        deviceName: `host-${command}`,
        platform: "linux",
      });
      const result = runCliCommand(configHome, [command], {
        GATEWAY_URL: undefined,
      });
      assert.equal(result.status, 0);
      assert.match(result.output, /cleared/);
      const cleared = JSON.parse(await readCredentialRaw(configHome)) as Record<
        string,
        unknown
      >;
      assert.equal(cleared.deviceToken, undefined);
      const listed = await requestJson(
        baseUrl,
        "/devices",
        { method: "GET", headers: { Authorization: `Bearer ${owner.token}` } },
        owner.cookieHeader,
      );
      const devices = listed.body as Array<{ id: string }>;
      assert.equal(
        devices.find((entry) => entry.id === device.id) === undefined,
        true,
      );
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  });

  it("strips a legacy session token from the credential", async () => {
    const configHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "device-mcp-cli-"),
    );
    await seedCredential(configHome, {
      gatewayUrl: baseUrl,
      deviceId: "00000000-0000-4000-8000-000000000009",
      deviceToken: "legacy-token",
      deviceName: "legacy",
      platform: "linux",
      sessionToken: "should-be-removed",
    });
    const result = runCliCommand(configHome, ["status"], {
      GATEWAY_URL: undefined,
    });
    assert.equal(result.status, 0);
    const raw = await readCredentialRaw(configHome);
    assert.equal(raw.includes("should-be-removed"), false);
    assert.equal(raw.includes("sessionToken"), false);
    fs.rmSync(configHome, { recursive: true, force: true });
  });

  it("resolves the default gateway with precedence", () => {
    const previous = process.env.GATEWAY_URL;
    try {
      delete process.env.GATEWAY_URL;
      assert.equal(gatewayUrlFromEnv(), undefined);
      assert.equal(resolveGatewayUrl(), defaultGatewayUrl);
      assert.equal(resolveGatewayUrl("http://localhost:9/"), "http://localhost:9");
      process.env.GATEWAY_URL = "http://localhost:8/";
      assert.equal(gatewayUrlFromEnv(), "http://localhost:8");
      assert.equal(resolveGatewayUrl(), "http://localhost:8");
      assert.equal(resolveGatewayUrl("http://localhost:7/"), "http://localhost:7");
      delete process.env.GATEWAY_URL;
      assert.equal(resolveGatewayUrl(""), defaultGatewayUrl);
    } finally {
      if (previous === undefined) delete process.env.GATEWAY_URL;
      else process.env.GATEWAY_URL = previous;
    }
  });
});
