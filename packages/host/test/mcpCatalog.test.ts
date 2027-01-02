import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import { createDeviceHost, startMcpCatalog } from "../dist/index.js";
import type { DeviceHost, McpCatalog, McpServers } from "../dist/index.js";

const SERVER_SCRIPT = `
import fs from "node:fs";
import readline from "node:readline";

const options = JSON.parse(process.argv[2] ?? "{}");
if (options.failOnStart) process.exit(1);
if (options.pidFile) fs.writeFileSync(options.pidFile, String(process.pid));
const tools = [
  {
    name: options.toolName ?? "ping",
    description: options.toolDescription ?? "Test tool",
    inputSchema: { type: "object", properties: {} }
  }
];
const rl = readline.createInterface({ input: process.stdin });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let timer = null;
let triggered = false;
if (options.triggerFile) {
  timer = setInterval(() => {
    if (triggered || !fs.existsSync(options.triggerFile)) return;
    triggered = true;
    clearInterval(timer);
    timer = null;
    const updated = {
      name: options.nextToolName ?? "pong",
      description: "Updated tool",
      inputSchema: { type: "object", properties: {} }
    };
    tools.splice(0, tools.length, updated);
    if (options.duplicateUpdatedTool) tools.push(updated);
    write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  }, 15);
}
const exit = () => {
  if (options.ignoreClose) return;
  if (timer) clearInterval(timer);
  process.exit(0);
};
if (options.ignoreClose) setInterval(() => {}, 1000);
rl.on("close", exit);
process.on("SIGTERM", exit);
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    if (options.rejectHandshake) {
      write({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: "handshake refused" }
      });
      return;
    }
    const serverInfo = { name: "reload-mcp", version: "1.0.0" };
    if (options.title) serverInfo.title = options.title;
    if (options.description) serverInfo.description = options.description;
    const result = {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: { listChanged: true } },
      serverInfo
    };
    if (options.instructions !== undefined) result.instructions = options.instructions;
    write({ jsonrpc: "2.0", id: message.id, result });
  } else if (message.method === "tools/list") {
    write({ jsonrpc: "2.0", id: message.id, result: { tools } });
  } else if (message.method === "tools/call") {
    if (options.callStartFile) fs.writeFileSync(options.callStartFile, "started");
    if (options.callDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.callDelayMs));
    }
    write({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: "called:" + message.params.name }] }
    });
  } else if (message.id !== undefined) {
    write({ jsonrpc: "2.0", id: message.id, result: {} });
  }
});
`;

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
    await sleep(30);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function resultText(result: ToolCallResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function readPid(file: string): number {
  return Number(fs.readFileSync(file, "utf8"));
}

function writeConfig(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

function fixture(): {
  dir: string;
  scriptPath: string;
  configPath: string;
  pidFile: (name: string) => string;
  command: (options: Record<string, unknown>) => string[];
  readConfig: () => Promise<McpServers>;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-catalog-"));
  const scriptPath = path.join(dir, "server.mjs");
  const configPath = path.join(dir, "mcp.json");
  fs.writeFileSync(scriptPath, SERVER_SCRIPT, "utf8");
  return {
    dir,
    scriptPath,
    configPath,
    pidFile: (name: string) => path.join(dir, `${name}.pid`),
    command: (options: Record<string, unknown>) => [
      process.execPath,
      scriptPath,
      JSON.stringify(options),
    ],
    readConfig: async () => {
      const raw = await fs.promises.readFile(configPath, "utf8");
      return JSON.parse(raw) as McpServers;
    },
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function callInstructions(host: DeviceHost, args: JsonObject) {
  return host.execute({
    id: crypto.randomUUID(),
    name: "mcp_instructions",
    arguments: args,
  });
}

async function listInstructions(host: DeviceHost): Promise<unknown[]> {
  const result = await callInstructions(host, {});
  assert.equal(result.isError ?? false, false);
  return JSON.parse(resultText(result)) as unknown[];
}

describe("live MCP catalog", () => {
  it("watches config changes and updates server processes, host tools, and mcp_instructions", async () => {
    const f = fixture();
    const alphaPidFile = f.pidFile("alpha");
    const betaOldPidFile = f.pidFile("beta-old");
    const betaNewPidFile = f.pidFile("beta-new");
    const gammaPidFile = f.pidFile("gamma");
    const deltaPidFile = f.pidFile("delta");
    const alphaOptions = {
      pidFile: alphaPidFile,
      instructions: "Alpha guide.",
    };
    const betaOldOptions = {
      pidFile: betaOldPidFile,
      instructions: "Beta old guide.",
      toolName: "v1",
    };
    const initialConfig: McpServers = {
      alpha: { command: f.command(alphaOptions) },
      beta: { command: f.command(betaOldOptions) },
      gamma: {
        command: f.command({
          pidFile: gammaPidFile,
          toolName: "ping",
        }),
      },
    };
    writeConfig(f.configPath, initialConfig);
    const catalogErrors: Array<{ name: string; error: unknown }> = [];
    const configErrors: unknown[] = [];
    let catalogNotifications = 0;
    let hostNotifications = 0;
    let catalog: McpCatalog | null = null;
    let host: DeviceHost | null = null;
    let unsubscribeCatalog: (() => void) | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        listChangedDebounceMs: 10,
        onError: (name, error) => catalogErrors.push({ name, error }),
        onConfigError: (error) => configErrors.push(error),
      });
      unsubscribeCatalog = catalog.subscribe(() => {
        catalogNotifications += 1;
      });
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "test-host",
        cwd: f.dir,
        mcpCatalog: catalog,
      });
      host.subscribe(() => {
        hostNotifications += 1;
      });

      assert.deepEqual(
        catalog.executors().map((executor) => executor.name),
        ["alpha", "beta", "gamma"],
      );
      const alphaExecutor = catalog
        .executors()
        .find((executor) => executor.name === "alpha");
      assert.ok(alphaExecutor);
      const alphaPid = readPid(alphaPidFile);
      const betaOldPid = readPid(betaOldPidFile);
      const gammaPid = readPid(gammaPidFile);
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ping"));
      assert.ok(host.info.tools.some((tool) => tool.name === "beta_v1"));
      assert.ok(host.info.tools.some((tool) => tool.name === "gamma_ping"));
      assert.equal(
        host.info.tools.some((tool) => tool.name === "mcp_instructions"),
        false,
      );
      assert.deepEqual(await listInstructions(host), [
        {
          name: "alpha",
          hasInstructions: true,
          summary: "Alpha guide.",
        },
        {
          name: "beta",
          hasInstructions: true,
          summary: "Beta old guide.",
        },
        {
          name: "gamma",
          hasInstructions: false,
        },
      ]);
      assert.deepEqual(host.info.mcpServers, [
        {
          name: "alpha",
          hasInstructions: true,
          instructionsSummary: "Alpha guide.",
          tools: ["alpha_ping"],
        },
        {
          name: "beta",
          hasInstructions: true,
          instructionsSummary: "Beta old guide.",
          tools: ["beta_v1"],
        },
        {
          name: "gamma",
          hasInstructions: false,
          tools: ["gamma_ping"],
        },
      ]);
      assert.equal(
        resultText(await callInstructions(host, { server: "beta" })),
        "Beta old guide.",
      );

      writeConfig(f.configPath, {
        alpha: initialConfig.alpha,
        beta: {
          command: f.command({
            pidFile: betaNewPidFile,
            title: "Beta Two",
            instructions: "Beta new guide.",
            toolName: "v2",
          }),
        },
        delta: {
          command: f.command({
            pidFile: deltaPidFile,
            description: "Delta desc",
            instructions: "Delta guide.",
            toolName: "deltatool",
          }),
        },
      });

      await waitFor(() => {
        if (!fs.existsSync(betaNewPidFile) || !fs.existsSync(deltaPidFile)) {
          return false;
        }
        return (
          catalog
            ?.executors()
            .map((executor) => executor.name)
            .join(",") === "alpha,beta,delta"
        );
      }, "catalog reload");
      await waitFor(
        () => catalogNotifications > 0 && hostNotifications > 0,
        "reload notifications",
      );
      await waitFor(
        () => !processAlive(betaOldPid) && !processAlive(gammaPid),
        "old processes stopped",
      );

      assert.equal(
        catalog.executors().find((executor) => executor.name === "alpha"),
        alphaExecutor,
      );
      assert.equal(readPid(alphaPidFile), alphaPid);
      assert.equal(processAlive(alphaPid), true);
      const betaExecutor = catalog
        .executors()
        .find((executor) => executor.name === "beta");
      assert.ok(betaExecutor);
      assert.deepEqual(
        betaExecutor.tools.map((tool) => tool.name),
        ["beta_v2"],
      );
      assert.equal(betaExecutor.instructions, "Beta new guide.");
      assert.equal(betaExecutor.title, "Beta Two");
      const deltaExecutor = catalog
        .executors()
        .find((executor) => executor.name === "delta");
      assert.ok(deltaExecutor);
      assert.deepEqual(
        deltaExecutor.tools.map((tool) => tool.name),
        ["delta_deltatool"],
      );
      assert.equal(deltaExecutor.instructions, "Delta guide.");

      assert.equal(
        host.info.tools.some((tool) => tool.name === "beta_v1"),
        false,
      );
      assert.equal(
        host.info.tools.some((tool) => tool.name === "gamma_ping"),
        false,
      );
      assert.ok(host.info.tools.some((tool) => tool.name === "beta_v2"));
      assert.ok(
        host.info.tools.some((tool) => tool.name === "delta_deltatool"),
      );
      assert.equal(
        host.info.tools.some((tool) => tool.name === "mcp_instructions"),
        false,
      );
      assert.deepEqual(await listInstructions(host), [
        {
          name: "alpha",
          hasInstructions: true,
          summary: "Alpha guide.",
        },
        {
          name: "beta",
          title: "Beta Two",
          hasInstructions: true,
          summary: "Beta new guide.",
        },
        {
          name: "delta",
          description: "Delta desc",
          hasInstructions: true,
          summary: "Delta guide.",
        },
      ]);
      assert.deepEqual(host.info.mcpServers, [
        {
          name: "alpha",
          hasInstructions: true,
          instructionsSummary: "Alpha guide.",
          tools: ["alpha_ping"],
        },
        {
          name: "beta",
          title: "Beta Two",
          hasInstructions: true,
          instructionsSummary: "Beta new guide.",
          tools: ["beta_v2"],
        },
        {
          name: "delta",
          description: "Delta desc",
          hasInstructions: true,
          instructionsSummary: "Delta guide.",
          tools: ["delta_deltatool"],
        },
      ]);
      assert.equal(
        resultText(await callInstructions(host, { server: "beta" })),
        "Beta new guide.",
      );
      const unknown = await callInstructions(host, { server: "gamma" });
      assert.equal(unknown.isError, true);
      assert.match(resultText(unknown), /alpha, beta, delta/);
      assert.equal(
        resultText(
          await host.execute({
            id: crypto.randomUUID(),
            name: "beta_v2",
            arguments: {},
          }),
        ),
        "called:v2",
      );
      assert.equal(
        resultText(
          await host.execute({
            id: crypto.randomUUID(),
            name: "delta_deltatool",
            arguments: {},
          }),
        ),
        "called:deltatool",
      );
      assert.equal(catalogErrors.length, 0);
      assert.equal(configErrors.length, 0);
    } finally {
      unsubscribeCatalog?.();
      if (host) await host.close?.();
      const alphaPid = fs.existsSync(alphaPidFile)
        ? readPid(alphaPidFile)
        : null;
      const deltaPid = fs.existsSync(deltaPidFile)
        ? readPid(deltaPidFile)
        : null;
      if (alphaPid !== null) {
        await waitFor(
          () => !processAlive(alphaPid),
          "alpha stopped after close",
        );
      }
      if (deltaPid !== null) {
        await waitFor(
          () => !processAlive(deltaPid),
          "delta stopped after close",
        );
      }
      f.cleanup();
    }
  });

  it("keeps running servers on malformed config and failed starts", async () => {
    const f = fixture();
    const alphaPidFile = f.pidFile("alpha");
    const alphaOptions = {
      pidFile: alphaPidFile,
      instructions: "Alpha guide.",
      toolName: "ok",
    };
    writeConfig(f.configPath, {
      alpha: { command: f.command(alphaOptions) },
    });
    const errors: Array<{ name: string; error: unknown }> = [];
    const configErrors: unknown[] = [];
    let hostNotifications = 0;
    let catalog: McpCatalog | null = null;
    let host: DeviceHost | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        listChangedDebounceMs: 10,
        onError: (name, error) => errors.push({ name, error }),
        onConfigError: (error) => configErrors.push(error),
      });
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "test-host",
        cwd: f.dir,
        mcpCatalog: catalog,
      });
      host.subscribe(() => {
        hostNotifications += 1;
      });
      const alphaExecutor = catalog.executors()[0];
      assert.ok(alphaExecutor);
      const alphaPid = readPid(alphaPidFile);
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ok"));

      fs.writeFileSync(f.configPath, "{not json", "utf8");
      await waitFor(() => configErrors.length === 1, "invalid json error");
      writeConfig(f.configPath, {
        alpha: { command: [] },
      });
      await waitFor(() => configErrors.length === 2, "invalid shape error");
      assert.deepEqual(
        catalog.executors().map((executor) => executor.name),
        ["alpha"],
      );
      assert.equal(catalog.executors()[0], alphaExecutor);
      assert.equal(processAlive(alphaPid), true);
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ok"));
      assert.equal(hostNotifications, 0);

      writeConfig(f.configPath, {
        alpha: {
          command: f.command({ failOnStart: true }),
        },
      });
      await waitFor(
        () => errors.some((entry) => entry.name === "alpha"),
        "failed replacement",
      );
      assert.equal(catalog.executors()[0], alphaExecutor);
      assert.equal(processAlive(alphaPid), true);
      assert.equal(
        resultText(await callInstructions(host, { server: "alpha" })),
        "Alpha guide.",
      );
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ok"));
      assert.equal(hostNotifications, 0);

      writeConfig(f.configPath, {
        alpha: { command: f.command(alphaOptions) },
        beta: {
          command: f.command({ failOnStart: true }),
        },
      });
      await waitFor(
        () => errors.some((entry) => entry.name === "beta"),
        "failed new server",
      );
      assert.equal(errors.length, 2);
      assert.deepEqual(
        catalog.executors().map((executor) => executor.name),
        ["alpha"],
      );
      assert.equal(catalog.executors()[0], alphaExecutor);
      assert.equal(processAlive(alphaPid), true);
      assert.ok(host.info.tools.some((tool) => tool.name === "alpha_ok"));
      assert.equal(
        host.info.tools.some((tool) => tool.name.startsWith("beta_")),
        false,
      );
      assert.equal(hostNotifications, 0);
    } finally {
      if (host) await host.close?.();
      if (fs.existsSync(alphaPidFile)) {
        const alphaPid = readPid(alphaPidFile);
        await waitFor(
          () => !processAlive(alphaPid),
          "alpha stopped after close",
        );
      }
      f.cleanup();
    }
  });

  it("refreshes tools from upstream list_changed without restarting the server", async () => {
    const f = fixture();
    const pidFile = f.pidFile("live");
    const triggerFile = path.join(f.dir, "trigger");
    writeConfig(f.configPath, {
      live: {
        command: f.command({
          pidFile,
          triggerFile,
          toolName: "ping",
          nextToolName: "pong",
          instructions: "Live guide.",
        }),
      },
    });
    const catalogErrors: Array<{ name: string; error: unknown }> = [];
    const configErrors: unknown[] = [];
    let catalogNotifications = 0;
    let hostNotifications = 0;
    let catalog: McpCatalog | null = null;
    let host: DeviceHost | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        listChangedDebounceMs: 10,
        onError: (name, error) => catalogErrors.push({ name, error }),
        onConfigError: (error) => configErrors.push(error),
      });
      catalog.subscribe(() => {
        catalogNotifications += 1;
      });
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "test-host",
        cwd: f.dir,
        mcpCatalog: catalog,
      });
      host.subscribe(() => {
        hostNotifications += 1;
      });
      const liveExecutor = catalog.executors()[0];
      assert.ok(liveExecutor);
      const pid = readPid(pidFile);
      assert.deepEqual(
        liveExecutor.tools.map((tool) => tool.name),
        ["live_ping"],
      );
      assert.ok(host.info.tools.some((tool) => tool.name === "live_ping"));

      fs.writeFileSync(triggerFile, "go", "utf8");
      await waitFor(
        () => catalogNotifications > 0 && hostNotifications > 0,
        "list changed notifications",
      );
      assert.equal(catalog.executors()[0], liveExecutor);
      assert.deepEqual(
        liveExecutor.tools.map((tool) => tool.name),
        ["live_pong"],
      );
      assert.equal(readPid(pidFile), pid);
      assert.equal(processAlive(pid), true);
      assert.equal(
        host.info.tools.some((tool) => tool.name === "live_ping"),
        false,
      );
      assert.ok(host.info.tools.some((tool) => tool.name === "live_pong"));
      assert.deepEqual(host.info.mcpServers, [
        {
          name: "live",
          hasInstructions: true,
          instructionsSummary: "Live guide.",
          tools: ["live_pong"],
        },
      ]);
      assert.equal(
        resultText(
          await host.execute({
            id: crypto.randomUUID(),
            name: "live_pong",
            arguments: {},
          }),
        ),
        "called:pong",
      );
      assert.equal(catalogErrors.length, 0);
      assert.equal(configErrors.length, 0);
    } finally {
      if (host) await host.close?.();
      if (fs.existsSync(pidFile)) {
        const pid = readPid(pidFile);
        await waitFor(() => !processAlive(pid), "live stopped after close");
      }
      f.cleanup();
    }
  });

  it("keeps the last good tools when a list_changed update is malformed", async () => {
    const f = fixture();
    const pidFile = f.pidFile("live");
    const triggerFile = path.join(f.dir, "trigger");
    writeConfig(f.configPath, {
      live: {
        command: f.command({
          pidFile,
          triggerFile,
          toolName: "ping",
          nextToolName: "broken",
          duplicateUpdatedTool: true,
        }),
      },
    });
    const errors: Array<{ name: string; error: unknown }> = [];
    let catalog: McpCatalog | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        listChangedDebounceMs: 10,
        onError: (name, error) => errors.push({ name, error }),
      });
      const executor = catalog.executors()[0];
      assert.ok(executor);
      const pid = readPid(pidFile);
      fs.writeFileSync(triggerFile, "go", "utf8");
      await waitFor(
        () => errors.some(({ name, error }) =>
          name === "live" && error instanceof Error && error.message.includes("duplicate MCP tool name")),
        "malformed list update error",
      );
      assert.equal(catalog.executors()[0], executor);
      assert.deepEqual(
        executor.tools.map((tool) => tool.name),
        ["live_ping"],
      );
      assert.equal(processAlive(pid), true);
      assert.equal(
        resultText(await executor.execute("live_ping", {})),
        "called:ping",
      );
    } finally {
      await catalog?.close();
      if (fs.existsSync(pidFile)) {
        const pid = readPid(pidFile);
        await waitFor(() => !processAlive(pid), "malformed update server stopped");
      }
      f.cleanup();
    }
  });

  it("removes dead server tools immediately and recovers on reload", async () => {
    const f = fixture();
    const pidFile = f.pidFile("dead");
    writeConfig(f.configPath, {
      dead: { command: f.command({ pidFile, toolName: "ping" }) },
    });
    const errors: Array<{ name: string; error: unknown }> = [];
    let hostNotifications = 0;
    let catalog: McpCatalog | null = null;
    let host: DeviceHost | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        onError: (name, error) => errors.push({ name, error }),
      });
      const deviceHost = createDeviceHost({
        id: crypto.randomUUID(),
        name: "test-host",
        cwd: f.dir,
        mcpCatalog: catalog,
      });
      host = deviceHost;
      deviceHost.subscribe(() => {
        hostNotifications += 1;
      });
      const oldPid = readPid(pidFile);
      assert.ok(deviceHost.info.tools.some((tool) => tool.name === "dead_ping"));
      process.kill(oldPid, "SIGKILL");
      await waitFor(
        () =>
          hostNotifications > 0 &&
          !deviceHost.info.tools.some((tool) => tool.name === "dead_ping"),
        "dead server tools removed",
      );
      assert.ok(errors.some((entry) => entry.name === "dead"));
      assert.deepEqual(catalog.executors(), []);

      await catalog.reload();
      await waitFor(
        () =>
          fs.existsSync(pidFile) &&
          readPid(pidFile) !== oldPid &&
          deviceHost.info.tools.some((tool) => tool.name === "dead_ping"),
        "dead server recovered on reload",
      );
      assert.equal(
        resultText(
          await deviceHost.execute({
            id: crypto.randomUUID(),
            name: "dead_ping",
            arguments: {},
          }),
        ),
        "called:ping",
      );
    } finally {
      if (host) await host.close?.();
      if (fs.existsSync(pidFile)) {
        const pid = readPid(pidFile);
        await waitFor(() => !processAlive(pid), "dead restarted stopped");
      }
      f.cleanup();
    }
  });

  it("drains in-flight calls before closing a replaced server", async () => {
    const f = fixture();
    const pidFile = f.pidFile("slow");
    const callStartFile = path.join(f.dir, "call-started");
    writeConfig(f.configPath, {
      slow: {
        command: f.command({
          pidFile,
          toolName: "ping",
          callDelayMs: 150,
          callStartFile,
        }),
      },
    });
    let catalog: McpCatalog | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        drainTimeoutMs: 1000,
        onError: () => {},
      });
      const executor = catalog.executors()[0];
      assert.ok(executor);
      const oldPid = readPid(pidFile);
      const pendingCall = executor.execute("slow_ping", {});
      await waitFor(() => fs.existsSync(callStartFile), "slow call started");
      writeConfig(f.configPath, {
        slow: { command: f.command({ pidFile, toolName: "pong" }) },
      });
      const result = await pendingCall;
      assert.equal(resultText(result), "called:ping");
      await waitFor(
        () =>
          catalog
            ?.executors()[0]
            ?.tools.some((tool) => tool.name === "slow_pong") === true,
        "replacement loaded",
      );
      assert.notEqual(readPid(pidFile), oldPid);
      await waitFor(
        () => !processAlive(oldPid),
        "old server stopped after drain",
      );
    } finally {
      await catalog?.close();
      if (fs.existsSync(pidFile)) {
        const pid = readPid(pidFile);
        await waitFor(() => !processAlive(pid), "replacement stopped");
      }
      f.cleanup();
    }
  });

  it("keeps the server alive after an aborted call produces a late response", async () => {
    const f = fixture();
    const pidFile = f.pidFile("abort");
    const callStartFile = path.join(f.dir, "abort-started");
    writeConfig(f.configPath, {
      abort: {
        command: f.command({
          pidFile,
          toolName: "ping",
          callDelayMs: 80,
          callStartFile,
        }),
      },
    });
    const errors: Array<{ name: string; error: unknown }> = [];
    let catalog: McpCatalog | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        onError: (name, error) => errors.push({ name, error }),
      });
      const executor = catalog.executors()[0];
      assert.ok(executor);
      const pid = readPid(pidFile);
      const controller = new AbortController();
      const pending = executor.execute("abort_ping", {}, controller.signal);
      await waitFor(() => fs.existsSync(callStartFile), "abort call started");
      controller.abort();
      await assert.rejects(pending);
      await sleep(140);
      assert.equal(processAlive(pid), true);
      assert.equal(catalog.executors()[0], executor);
      assert.ok(executor.tools.some((tool) => tool.name === "abort_ping"));
      assert.ok(errors.some((entry) => entry.name === "abort"));
      assert.equal(
        resultText(await executor.execute("abort_ping", {})),
        "called:ping",
      );
    } finally {
      await catalog?.close();
      if (fs.existsSync(pidFile)) {
        const pid = readPid(pidFile);
        await waitFor(() => !processAlive(pid), "abort server stopped");
      }
      f.cleanup();
    }
  });

  it("closes a stubborn child and transport when the MCP handshake fails", async () => {
    const f = fixture();
    const pidFile = f.pidFile("broken");
    writeConfig(f.configPath, {
      broken: {
        command: f.command({
          pidFile,
          rejectHandshake: true,
          ignoreClose: true,
        }),
      },
    });
    const errors: Array<{ name: string; error: unknown }> = [];
    let catalog: McpCatalog | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        configPath: f.configPath,
        pollIntervalMs: 30,
        debounceMs: 20,
        onError: (name, error) => errors.push({ name, error }),
      });
      await waitFor(
        () => errors.some((entry) => entry.name === "broken"),
        "handshake failure reported",
        8_000,
      );
      assert.deepEqual(catalog.executors(), []);
      const pid = readPid(pidFile);
      assert.equal(processAlive(pid), false);
    } finally {
      await catalog?.close();
      f.cleanup();
    }
  });

  it("returns false from reload on invalid config and true on valid config", async () => {
    const f = fixture();
    writeConfig(f.configPath, {});
    const configErrors: unknown[] = [];
    let catalog: McpCatalog | null = null;
    try {
      catalog = await startMcpCatalog({
        readConfig: f.readConfig,
        onConfigError: (error) => configErrors.push(error),
      });
      assert.equal(await catalog.reload(), true);
      assert.equal(configErrors.length, 0);

      fs.writeFileSync(f.configPath, "{not json", "utf8");
      assert.equal(await catalog.reload(), false);
      assert.equal(configErrors.length, 1);

      writeConfig(f.configPath, { bad: { command: [] } });
      assert.equal(await catalog.reload(), false);
      assert.equal(configErrors.length, 2);

      writeConfig(f.configPath, {});
      assert.equal(await catalog.reload(), true);
      assert.equal(configErrors.length, 2);
    } finally {
      await catalog?.close();
      f.cleanup();
    }
  });
});
