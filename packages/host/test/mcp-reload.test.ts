import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDeviceHost, startMcpSupervisor } from "../dist/index.js";
import type {
  McpExecutor,
  McpServerConfig,
  McpServers,
} from "../dist/index.js";

const fixture = path.resolve(process.cwd(), "fixtures/mcp-server.mjs");

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  condition: () => boolean,
  label: string,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(25);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPid(pidFile: string): number {
  return Number(fs.readFileSync(pidFile, "utf8").trim());
}

function writeConfig(configPath: string, servers: McpServers): void {
  fs.writeFileSync(
    configPath,
    `${JSON.stringify({ servers }, null, 2)}\n`,
    "utf8",
  );
}

async function readConfig(configPath: string): Promise<McpServers> {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    return {};
  }
  const parsed = JSON.parse(raw) as { servers?: unknown };
  const servers = parsed?.servers;
  if (typeof servers !== "object" || servers === null) {
    throw new Error("expected { servers: { ... } }");
  }
  const result: McpServers = {};
  for (const [name, value] of Object.entries(servers)) {
    const entry = value as McpServerConfig | null;
    if (
      !entry ||
      !Array.isArray(entry.command) ||
      entry.command.length === 0 ||
      !entry.command.every((part) => typeof part === "string")
    ) {
      throw new Error(`server ${name} needs a command array`);
    }
    result[name] = entry;
  }
  return result;
}

function fixtureConfig(
  tools: string,
  pidFile: string,
  extraEnv: Record<string, string> = {},
): McpServerConfig {
  return {
    command: [process.execPath, fixture],
    env: {
      MCP_TOOLS: tools,
      MCP_PID_FILE: pidFile,
      ...extraEnv,
    },
  };
}

function toolNames(executors: readonly McpExecutor[]): string[] {
  return executors.flatMap((executor) =>
    executor.tools.map((tool) => tool.name),
  );
}

function resultText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text ?? "" : ""))
    .join("");
}

describe("MCP supervisor hot reload", () => {
  it("watches config and adds, changes, and removes real MCP servers", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    const pidB = path.join(dir, "beta.pid");
    writeConfig(configPath, {
      alpha: fixtureConfig("ping,echo", pidA),
    });
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      listChangedDebounceMs: 20,
      drainTimeoutMs: 1500,
    });
    try {
      assert.deepEqual(
        supervisor.executors().map((executor) => executor.name),
        ["alpha"],
      );
      assert.deepEqual(toolNames(supervisor.executors()).sort(), [
        "alpha_echo",
        "alpha_ping",
      ]);
      const initial = await supervisor
        .executors()[0]!
        .execute("alpha_echo", { message: "hi" });
      assert.match(resultText(initial), /echo:hi/);
      const alphaPid = readPid(pidA);

      writeConfig(configPath, {
        alpha: fixtureConfig("ping,echo", pidA),
        beta: fixtureConfig("ping", pidB),
      });
      await waitFor(
        () =>
          supervisor
            .executors()
            .map((executor) => executor.name)
            .join(",") === "alpha,beta",
        "beta added",
      );
      assert.equal(readPid(pidA), alphaPid);
      assert.deepEqual(toolNames(supervisor.executors()).sort(), [
        "alpha_echo",
        "alpha_ping",
        "beta_ping",
      ]);
      const betaPid = readPid(pidB);
      assert.ok(isAlive(betaPid));

      writeConfig(configPath, {
        alpha: fixtureConfig("ping,echo", pidA),
      });
      await waitFor(
        () =>
          supervisor
            .executors()
            .map((executor) => executor.name)
            .join(",") === "alpha",
        "beta removed",
      );
      assert.deepEqual(toolNames(supervisor.executors()).sort(), [
        "alpha_echo",
        "alpha_ping",
      ]);
      await waitFor(() => !isAlive(betaPid), "beta process stopped");

      writeConfig(configPath, {
        alpha: fixtureConfig("ping,extra", pidA),
      });
      await waitFor(
        () =>
          toolNames(supervisor.executors())
            .sort()
            .join(",") === "alpha_extra,alpha_ping",
        "alpha replaced",
      );
      const replaced = await supervisor
        .executors()[0]!
        .execute("alpha_extra", { message: "new" });
      assert.match(resultText(replaced), /extra:new/);
      await waitFor(() => !isAlive(alphaPid), "old alpha process stopped");
      assert.notEqual(readPid(pidA), alphaPid);
      assert.equal(supervisor.executors()[0]!.name, "alpha");
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the previous snapshot when mcp.json is malformed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    writeConfig(configPath, { alpha: fixtureConfig("ping", pidA) });
    const configErrors: unknown[] = [];
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
      onConfigError: (error) => configErrors.push(error),
    });
    try {
      const alphaPid = readPid(pidA);
      fs.writeFileSync(configPath, '{"servers": {', "utf8");
      await waitFor(() => configErrors.length >= 1, "config error");
      await sleep(150);
      assert.deepEqual(toolNames(supervisor.executors()), ["alpha_ping"]);
      const result = await supervisor
        .executors()[0]!
        .execute("alpha_ping", { message: "still" });
      assert.match(resultText(result), /ping:still/);
      assert.equal(readPid(pidA), alphaPid);

      writeConfig(configPath, {
        alpha: fixtureConfig("ping", pidA),
        beta: fixtureConfig("ping", path.join(dir, "beta.pid")),
      });
      await waitFor(
        () =>
          supervisor
            .executors()
            .map((executor) => executor.name)
            .join(",") === "alpha,beta",
        "recovered config reload",
      );
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the old server on failed swap and skips failed new servers", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    writeConfig(configPath, { alpha: fixtureConfig("ping", pidA) });
    const errors: Array<{ name: string; error: unknown }> = [];
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
      onError: (name, error) => errors.push({ name, error }),
    });
    try {
      const alphaPid = readPid(pidA);
      writeConfig(configPath, {
        alpha: fixtureConfig("ping", pidA, { MCP_FAIL_START: "1" }),
        beta: {
          command: [process.execPath, "-e", "process.exit(1)"],
        },
      });
      await waitFor(
        () =>
          errors.some((entry) => entry.name === "alpha") &&
          errors.some((entry) => entry.name === "beta"),
        "both failures reported",
      );
      assert.deepEqual(
        supervisor.executors().map((executor) => executor.name),
        ["alpha"],
      );
      assert.deepEqual(toolNames(supervisor.executors()), ["alpha_ping"]);
      assert.equal(readPid(pidA), alphaPid);
      assert.ok(isAlive(alphaPid));
      const result = await supervisor
        .executors()[0]!
        .execute("alpha_ping", { message: "kept" });
      assert.match(resultText(result), /ping:kept/);
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops dead server tools and recovers on reload", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    writeConfig(configPath, { alpha: fixtureConfig("ping", pidA) });
    const errors: Array<{ name: string; error: unknown }> = [];
    let changes = 0;
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
      onError: (name, error) => errors.push({ name, error }),
    });
    supervisor.subscribe(() => {
      changes += 1;
    });
    try {
      const deadPid = readPid(pidA);
      process.kill(deadPid, "SIGKILL");
      await waitFor(() => supervisor.executors().length === 0, "dead tools removed");
      await waitFor(
        () => errors.some((entry) => entry.name === "alpha"),
        "dead server error",
      );
      assert.ok(changes >= 1);
      assert.deepEqual(toolNames(supervisor.executors()), []);

      await supervisor.reload();
      await waitFor(
        () =>
          supervisor.executors().length === 1 &&
          toolNames(supervisor.executors()).join(",") === "alpha_ping",
        "server restarted on reload",
      );
      const revivedPid = readPid(pidA);
      assert.notEqual(revivedPid, deadPid);
      assert.ok(isAlive(revivedPid));
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refreshes tools from upstream list_changed without restarting", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    const dynamicFile = path.join(dir, "tools.json");
    fs.writeFileSync(dynamicFile, JSON.stringify(["ping", "one"]), "utf8");
    writeConfig(configPath, {
      alpha: fixtureConfig("ping", pidA, {
        MCP_DYNAMIC_FILE: dynamicFile,
      }),
    });
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      listChangedDebounceMs: 30,
      drainTimeoutMs: 1000,
    });
    try {
      await waitFor(
        () =>
          toolNames(supervisor.executors()).sort().join(",") ===
          "alpha_one,alpha_ping",
        "initial dynamic tools",
      );
      const pid = readPid(pidA);
      fs.writeFileSync(dynamicFile, JSON.stringify(["ping", "two"]), "utf8");
      await waitFor(
        () =>
          toolNames(supervisor.executors()).sort().join(",") ===
          "alpha_ping,alpha_two",
        "refreshed dynamic tools",
      );
      assert.equal(readPid(pidA), pid);
      const result = await supervisor
        .executors()[0]!
        .execute("alpha_two", { message: "fresh" });
      assert.match(resultText(result), /two:fresh/);
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reloads config written immediately during initial load", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    const pidB = path.join(dir, "beta.pid");
    writeConfig(configPath, { alpha: fixtureConfig("ping", pidA) });
    let firstRead = true;
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: async () => {
        const config = await readConfig(configPath);
        if (firstRead) {
          firstRead = false;
          writeConfig(configPath, {
            alpha: fixtureConfig("ping,echo", pidA),
            beta: fixtureConfig("ping", pidB),
          });
        }
        return config;
      },
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
    });
    try {
      await waitFor(
        () =>
          supervisor
            .executors()
            .map((executor) => executor.name)
            .join(",") === "alpha,beta" &&
          toolNames(supervisor.executors()).sort().join(",") ===
            "alpha_echo,alpha_ping,beta_ping",
        "immediate config write reloaded",
      );
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not resurrect a server that dies while another reload start is pending", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const pidA = path.join(dir, "alpha.pid");
    const pidB = path.join(dir, "beta.pid");
    let servers: McpServers = {
      alpha: fixtureConfig("ping", pidA),
      beta: fixtureConfig("ping", pidB),
    };
    const supervisor = await startMcpSupervisor({
      readConfig: async () => servers,
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
    });
    try {
      const oldAlpha = readPid(pidA);
      const oldBeta = readPid(pidB);
      servers = {
        alpha: fixtureConfig("ping", pidA),
        beta: fixtureConfig("ping", pidB, { MCP_START_DELAY_MS: "500" }),
      };
      const reload = supervisor.reload();
      await waitFor(
        () => readPid(pidB) !== oldBeta,
        "replacement beta process started",
      );
      process.kill(oldAlpha, "SIGKILL");
      await reload;
      assert.deepEqual(
        supervisor.executors().map((executor) => executor.name),
        ["beta"],
      );
      assert.deepEqual(toolNames(supervisor.executors()), ["beta_ping"]);
      await waitFor(() => !isAlive(oldAlpha), "alpha stayed dead");
      await waitFor(() => !isAlive(oldBeta), "old beta closed");
      assert.notEqual(readPid(pidB), oldBeta);
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not commit a server that dies during startup", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const pidGamma = path.join(dir, "gamma.pid");
    let servers: McpServers = {};
    const errors: Array<{ name: string; error: unknown }> = [];
    const supervisor = await startMcpSupervisor({
      readConfig: async () => servers,
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
      onError: (name, error) => errors.push({ name, error }),
    });
    try {
      servers = {
        gamma: fixtureConfig("ping", pidGamma, { MCP_START_DELAY_MS: "500" }),
      };
      const reload = supervisor.reload();
      await waitFor(() => fs.existsSync(pidGamma), "gamma spawned");
      const deadPid = readPid(pidGamma);
      process.kill(deadPid, "SIGKILL");
      await reload;
      assert.deepEqual(supervisor.executors(), []);
      assert.ok(errors.some((entry) => entry.name === "gamma"));
      await waitFor(() => !isAlive(deadPid), "gamma stopped");

      servers = { gamma: fixtureConfig("ping", pidGamma) };
      await supervisor.reload();
      await waitFor(
        () => toolNames(supervisor.executors()).join(",") === "gamma_ping",
        "gamma recovered on later reload",
      );
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drains in-flight calls before closing a replaced server", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-supervisor-"));
    const configPath = path.join(dir, "mcp.json");
    const pidA = path.join(dir, "alpha.pid");
    writeConfig(configPath, { alpha: fixtureConfig("slow", pidA) });
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 2000,
    });
    try {
      const oldPid = readPid(pidA);
      const executor = supervisor.executors()[0]!;
      const pending = executor.execute("alpha_slow", {
        message: "drained",
        waitMs: 350,
      });
      await sleep(50);
      writeConfig(configPath, {});
      await supervisor.reload();
      const result = await pending;
      assert.match(resultText(result), /slow:drained/);
      await waitFor(() => !isAlive(oldPid), "old process closed after drain");
      assert.deepEqual(supervisor.executors(), []);
    } finally {
      await supervisor.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("DeviceHost live snapshots", () => {
  it("updates info and describe, notifies subscribers, and routes new tools after reload", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-host-reload-"));
    const configPath = path.join(dir, "mcp.json");
    writeConfig(configPath, {
      alpha: fixtureConfig("ping", path.join(dir, "alpha.pid")),
    });
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
    });
    const host = createDeviceHost({
      id: crypto.randomUUID(),
      name: "reload-host",
      cwd: dir,
      mcpCatalog: supervisor,
    });
    const snapshots: string[][] = [];
    host.subscribe((info) => {
      snapshots.push(info.tools.map((tool) => tool.name));
    });
    try {
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ping"));
      assert.ok(
        (await host.describe()).tools.some((tool) => tool.name === "alpha_ping"),
      );

      writeConfig(configPath, {
        alpha: fixtureConfig("ping", path.join(dir, "alpha.pid")),
        beta: fixtureConfig("pong", path.join(dir, "beta.pid")),
      });
      await waitFor(
        () => host.info.tools.some((tool) => tool.name === "beta_pong"),
        "host snapshot includes beta",
      );
      assert.ok(
        (await host.describe()).tools.some((tool) => tool.name === "beta_pong"),
      );
      assert.ok(
        snapshots.some((names) => names.includes("beta_pong")),
      );
      const result = await host.execute({
        id: crypto.randomUUID(),
        name: "beta_pong",
        arguments: { message: "through-host" },
      });
      assert.match(resultText(result), /pong:through-host/);
    } finally {
      await host.close?.();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves prefixed tool collisions deterministically by server name", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-host-collide-"));
    const configPath = path.join(dir, "mcp.json");
    writeConfig(configPath, {
      a_b: fixtureConfig("c", path.join(dir, "a_b.pid")),
      a: fixtureConfig("b_c", path.join(dir, "a.pid")),
    });
    const supervisor = await startMcpSupervisor({
      configPath,
      readConfig: () => readConfig(configPath),
      pollIntervalMs: 20,
      debounceMs: 20,
      drainTimeoutMs: 1000,
    });
    const collisions: Array<{ toolName: string; serverName: string }> = [];
    const host = createDeviceHost({
      id: crypto.randomUUID(),
      name: "collision-host",
      cwd: dir,
      mcpCatalog: supervisor,
      onToolCollision: (toolName, serverName) =>
        collisions.push({ toolName, serverName }),
    });
    try {
      const matches = host.info.tools.filter(
        (tool) => tool.name === "a_b_c",
      );
      assert.equal(matches.length, 1);
      assert.ok(
        collisions.some(
          (entry) => entry.toolName === "a_b_c" && entry.serverName === "a_b",
        ),
      );
      const result = await host.execute({
        id: crypto.randomUUID(),
        name: "a_b_c",
        arguments: { message: "winner" },
      });
      assert.match(resultText(result), /^b_c:winner$/);
    } finally {
      await host.close?.();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
