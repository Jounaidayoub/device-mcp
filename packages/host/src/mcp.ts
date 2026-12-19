import fs from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  JsonObject,
  ToolCallContent,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import { stableStringify } from "./stableJson.js";

export interface McpServerConfig {
  command: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
}

export type McpServers = Record<string, McpServerConfig>;

export interface McpExecutor {
  readonly name: string;
  readonly tools: ToolDefinition[];
  execute(
    toolName: string,
    args: JsonObject,
    signal?: AbortSignal,
  ): Promise<ToolCallResult>;
  close(): Promise<void>;
}

export interface McpCatalog {
  executors(): readonly McpExecutor[];
  subscribe(listener: () => void): () => void;
  close?(): Promise<void>;
}

export interface McpReloadResult {
  readonly active: readonly string[];
  readonly toolCount: number;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly failed: readonly string[];
}

export interface McpSupervisorOptions {
  readConfig(): Promise<McpServers>;
  configPath?: string;
  pollIntervalMs?: number;
  debounceMs?: number;
  drainTimeoutMs?: number;
  listChangedDebounceMs?: number;
  onError?(serverName: string, error: unknown): void;
  onConfigError?(error: unknown): void;
  onReload?(result: McpReloadResult): void;
}

export interface McpSupervisor extends McpCatalog {
  reload(): Promise<void>;
  close(): Promise<void>;
}

export interface StartMcpOptions {
  onError?(serverName: string, error: unknown): void;
}

interface ServerCallbacks {
  onToolsChanged?(): void;
  onDead?(error: unknown): void;
  onError?(error: unknown): void;
}

interface ListedTool {
  name: string;
  description?: string | null;
  inputSchema: unknown;
}

interface RawBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

const DEFAULT_WATCH_POLL_MS = 200;
const DEFAULT_DEBOUNCE_MS = 100;
const DEFAULT_DRAIN_TIMEOUT_MS = 5000;
const DEFAULT_LIST_CHANGED_DEBOUNCE_MS = 300;

function toContent(blocks: readonly RawBlock[]): ToolCallContent[] {
  const content: ToolCallContent[] = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    } else if (
      block.type === "image" &&
      typeof block.data === "string" &&
      typeof block.mimeType === "string"
    ) {
      content.push({ type: "image", data: block.data, mimeType: block.mimeType });
    }
  }
  return content;
}

function mapTools(
  serverName: string,
  listed: readonly ListedTool[],
): { tools: ToolDefinition[]; originals: Map<string, string> } {
  const originals = new Map<string, string>();
  const tools: ToolDefinition[] = [];
  for (const tool of listed) {
    const prefixed = `${serverName}_${tool.name}`;
    originals.set(prefixed, tool.name);
    tools.push({
      name: prefixed,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema as JsonObject,
    });
  }
  return { tools, originals };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function configSignature(config: McpServerConfig): string {
  const env = config.env
    ? Object.fromEntries(
        Object.entries(config.env).sort(([left], [right]) =>
          compareText(left, right),
        ),
      )
    : undefined;
  return stableStringify({
    command: config.command,
    ...(env !== undefined ? { env } : {}),
    ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
  });
}

async function startServer(
  name: string,
  config: McpServerConfig,
  callbacks: ServerCallbacks = {},
  options: {
    drainTimeoutMs?: number;
    listChangedDebounceMs?: number;
  } = {},
): Promise<McpExecutor> {
  const [command, ...args] = config.command;
  if (!command) {
    throw new Error("command is empty");
  }
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const listChangedDebounceMs =
    options.listChangedDebounceMs ?? DEFAULT_LIST_CHANGED_DEBOUNCE_MS;
  let closing = false;
  let ready = false;
  let pendingRefresh = false;
  let refreshSeq = 0;
  let activeCalls = 0;
  const drainWaiters = new Set<() => void>();

  const client = new Client(
    { name: "device-mcp-host", version: "0.0.0" },
    {
      listChanged: {
        tools: {
          autoRefresh: false,
          debounceMs: listChangedDebounceMs,
          onChanged: () => {
            if (closing) return;
            if (!ready) {
              pendingRefresh = true;
              return;
            }
            void refreshTools();
          },
        },
      },
    },
  );
  client.onerror = (error) => {
    if (!closing) callbacks.onError?.(error);
  };
  client.onclose = () => {
    if (!closing) callbacks.onDead?.(new Error(`mcp server ${name} closed`));
  };
  const transport = new StdioClientTransport({
    command,
    args,
    ...(config.env ? { env: config.env } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
  });

  let current = { tools: [] as ToolDefinition[], originals: new Map<string, string>() };

  async function refreshTools(): Promise<void> {
    if (closing) return;
    const seq = ++refreshSeq;
    try {
      const listed = await client.listTools(undefined, { cacheMode: "refresh" });
      if (closing || seq !== refreshSeq) return;
      current = mapTools(name, listed.tools as unknown as ListedTool[]);
      callbacks.onToolsChanged?.();
    } catch (error) {
      if (!closing) callbacks.onError?.(error);
    }
  }

  function notifyDrained(): void {
    if (activeCalls !== 0) return;
    for (const wake of drainWaiters) wake();
    drainWaiters.clear();
  }

  async function waitForDrain(): Promise<void> {
    if (activeCalls === 0) return;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        drainWaiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(() => {
        drainWaiters.delete(wake);
        resolve();
      }, drainTimeoutMs);
      drainWaiters.add(wake);
    });
  }

  let closingPromise: Promise<void> | null = null;

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    current = mapTools(name, listed.tools as unknown as ListedTool[]);
    ready = true;
    if (pendingRefresh && !closing) {
      pendingRefresh = false;
      void refreshTools();
    }
  } catch (error) {
    closing = true;
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    throw error;
  }

  return {
    name,
    get tools() {
      return current.tools;
    },
    async execute(toolName, toolArgs, signal) {
      if (closing) {
        throw new Error(`mcp server ${name} is closed`);
      }
      const original = current.originals.get(toolName);
      if (original === undefined) {
        throw new Error(`unknown tool ${toolName}`);
      }
      activeCalls += 1;
      try {
        const result = await client.callTool(
          { name: original, arguments: toolArgs },
          signal ? { signal } : undefined,
        );
        const structured = (result as { structuredContent?: unknown })
          .structuredContent;
        return {
          content: toContent(
            ((result as { content?: unknown }).content ?? []) as RawBlock[],
          ),
          ...(structured !== null &&
          typeof structured === "object" &&
          !Array.isArray(structured)
            ? { structuredContent: structured as Record<string, unknown> }
            : {}),
          ...((result as { isError?: boolean }).isError !== undefined
            ? { isError: (result as { isError?: boolean }).isError as boolean }
            : {}),
        };
      } finally {
        activeCalls -= 1;
        notifyDrained();
      }
    },
    async close() {
      if (closingPromise) return closingPromise;
      closing = true;
      closingPromise = (async () => {
        await waitForDrain();
        await client.close().catch(() => {});
      })();
      return closingPromise;
    },
  };
}

export async function startMcpServers(
  servers: McpServers,
  options: StartMcpOptions = {},
): Promise<McpExecutor[]> {
  const entries = Object.entries(servers)
    .filter(([, config]) => config.enabled !== false)
    .sort(([left], [right]) => compareText(left, right));
  const started = await Promise.all(
    entries.map(async ([name, config]) => {
      try {
        return await startServer(name, config, {
          onError: (error) => options.onError?.(name, error),
        });
      } catch (error) {
        options.onError?.(name, error);
        return null;
      }
    }),
  );
  return started.filter((executor): executor is McpExecutor => executor !== null);
}

interface ServerEntry {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly signature: string;
  readonly generation: number;
  executor: McpExecutor | null;
  dead: boolean;
  deadError: unknown;
}

interface ActiveServer extends ServerEntry {
  executor: McpExecutor;
}

interface PublishedEntry {
  readonly executor: McpExecutor;
  readonly tools: string;
}

function readConfigSnapshot(configPath: string): string | null {
  try {
    return fs.readFileSync(configPath, "utf8");
  } catch {
    return null;
  }
}

export async function startMcpSupervisor(
  options: McpSupervisorOptions,
): Promise<McpSupervisor> {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WATCH_POLL_MS;
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const listChangedDebounceMs =
    options.listChangedDebounceMs ?? DEFAULT_LIST_CHANGED_DEBOUNCE_MS;
  const configPath = options.configPath;
  const initialConfigSnapshot = configPath
    ? readConfigSnapshot(configPath)
    : null;

  let active = new Map<string, ActiveServer>();
  let lastPublished: PublishedEntry[] = [];
  const listeners = new Set<() => void>();
  let closed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reloadChain: Promise<void> = Promise.resolve();
  let generationCounter = 0;
  let lastConfigSnapshot: string | null = initialConfigSnapshot;

  function sortedActive(): ActiveServer[] {
    return Array.from(active.values()).sort((left, right) =>
      compareText(left.name, right.name),
    );
  }

  function executors(): McpExecutor[] {
    return sortedActive().map((entry) => entry.executor);
  }

  function closeEntry(entry: ServerEntry): Promise<void> {
    const executor = entry.executor;
    if (!executor) return Promise.resolve();
    return executor.close().catch(() => {});
  }

  function handleDead(entry: ServerEntry, error: unknown): void {
    if (entry.dead) return;
    entry.dead = true;
    entry.deadError = error;
    const current = active.get(entry.name);
    if (current === entry) {
      active.delete(entry.name);
      publishSnapshot();
      options.onError?.(entry.name, error);
    }
    if (entry.executor) void closeEntry(entry);
  }

  function publishSnapshot(): void {
    const current = sortedActive();
    const nextPublished: PublishedEntry[] = current.map((entry) => ({
      executor: entry.executor,
      tools: stableStringify(entry.executor.tools),
    }));
    const unchanged =
      nextPublished.length === lastPublished.length &&
      nextPublished.every((entry, index) => {
        const previous = lastPublished[index];
        return (
          previous !== undefined &&
          previous.executor === entry.executor &&
          previous.tools === entry.tools
        );
      });
    if (unchanged) return;
    lastPublished = nextPublished;
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {}
    }
  }

  async function createEntry(
    name: string,
    config: McpServerConfig,
    signature: string,
  ): Promise<ServerEntry> {
    const entry: ServerEntry = {
      name,
      config,
      signature,
      generation: ++generationCounter,
      executor: null,
      dead: false,
      deadError: undefined,
    };
    const executor = await startServer(
      name,
      config,
      {
        onToolsChanged: () => {
          if (!entry.dead && active.get(name) === entry) publishSnapshot();
        },
        onDead: (error) => handleDead(entry, error),
        onError: (error) => options.onError?.(name, error),
      },
      { drainTimeoutMs, listChangedDebounceMs },
    );
    entry.executor = executor;
    if (entry.dead) await closeEntry(entry);
    return entry;
  }

  async function applyReload(
    initial: boolean,
  ): Promise<McpReloadResult | null> {
    if (closed) return null;
    let servers: McpServers;
    try {
      servers = await options.readConfig();
    } catch (error) {
      options.onConfigError?.(error);
      if (!initial) return null;
      servers = {};
    }
    const desired = Object.entries(servers)
      .filter(([, config]) => config.enabled !== false)
      .sort(([left], [right]) => compareText(left, right));
    const desiredNames = new Set(desired.map(([name]) => name));
    const added: string[] = [];
    const removed = Array.from(active.keys()).filter(
      (name) => !desiredNames.has(name),
    );
    const changed: string[] = [];
    const failed: string[] = [];
    const starts: Array<{
      name: string;
      config: McpServerConfig;
      signature: string;
      replacing?: ActiveServer;
    }> = [];

    for (const [name, config] of desired) {
      let signature: string;
      try {
        signature = configSignature(config);
      } catch (error) {
        options.onError?.(name, error);
        failed.push(name);
        continue;
      }
      const existing = active.get(name);
      if (existing && !existing.dead && existing.signature === signature) {
        continue;
      }
      if (existing) {
        changed.push(name);
        starts.push({ name, config, signature, replacing: existing });
      } else {
        added.push(name);
        starts.push({ name, config, signature });
      }
    }

    const started = await Promise.all(
      starts.map(async (action) => {
        try {
          return {
            action,
            entry: await createEntry(
              action.name,
              action.config,
              action.signature,
            ),
          };
        } catch (error) {
          options.onError?.(action.name, error);
          failed.push(action.name);
          return { action, entry: null };
        }
      }),
    );

    const closing: ServerEntry[] = [];
    for (const [name, entry] of Array.from(active.entries())) {
      if (!desiredNames.has(name)) {
        active.delete(name);
        closing.push(entry);
      }
    }
    for (const result of started) {
      const { action, entry } = result;
      if (!entry) continue;
      if (entry.dead || !entry.executor) {
        options.onError?.(
          action.name,
          entry.deadError ?? new Error(`mcp server ${action.name} stopped`),
        );
        failed.push(action.name);
        closing.push(entry);
        continue;
      }
      const existing = active.get(action.name);
      if (existing) closing.push(existing);
      active.set(action.name, entry as ActiveServer);
    }
    publishSnapshot();
    if (closing.length > 0) {
      await Promise.all(closing.map((entry) => closeEntry(entry)));
    }

    const summary: McpReloadResult = {
      active: sortedActive().map((entry) => entry.name),
      toolCount: executors().reduce(
        (total, executor) => total + executor.tools.length,
        0,
      ),
      added,
      removed,
      changed,
      failed,
    };
    if (!initial) options.onReload?.(summary);
    return summary;
  }

  function scheduleReload(): void {
    if (closed) return;
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void reload().catch((error) => options.onConfigError?.(error));
    }, debounceMs);
  }

  function reload(): Promise<void> {
    if (closed) return Promise.resolve();
    const run = reloadChain.then(async () => {
      if (closed) return;
      await applyReload(false);
    });
    reloadChain = run.catch(() => {});
    return run;
  }

  await applyReload(true).catch((error) => options.onConfigError?.(error));

  const checkConfigChange = () => {
    if (closed || !configPath) return;
    const next = readConfigSnapshot(configPath);
    if (next === lastConfigSnapshot) return;
    lastConfigSnapshot = next;
    scheduleReload();
  };
  if (configPath && !closed) {
    checkConfigChange();
    pollTimer = setInterval(checkConfigChange, pollIntervalMs);
  }

  return {
    executors,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    async close() {
      if (closed) return;
      closed = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      await reloadChain.catch(() => {});
      const closing = sortedActive();
      active = new Map();
      lastPublished = [];
      await Promise.all(closing.map((entry) => closeEntry(entry)));
    },
  };
}
