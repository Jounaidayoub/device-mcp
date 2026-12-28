import { isDeepStrictEqual } from "node:util";
import type {
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import type { HostActivity } from "./activity/events.js";
import { emitHostActivity } from "./activity/observe.js";
import { startMcpServer } from "./mcpServer.js";
import { watchConfig } from "./watchConfig.js";
import type { ConfigWatcher } from "./watchConfig.js";

export interface McpServerConfig {
  command: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
}

export type McpServers = Record<string, McpServerConfig>;

export interface McpExecutor {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly tools: ToolDefinition[];
  execute(
    toolName: string,
    args: JsonObject,
    signal?: AbortSignal,
  ): Promise<ToolCallResult>;
  close(): Promise<void>;
}

export interface StartMcpOptions {
  onError?(serverName: string, error: unknown): void;
  activity?: HostActivity;
}

export interface McpCatalog {
  executors(): readonly McpExecutor[];
  subscribe(listener: () => void): () => void;
  reload(): Promise<void>;
  close(): Promise<void>;
}

export interface StartMcpCatalogOptions {
  readConfig(): Promise<McpServers>;
  configPath?: string;
  pollIntervalMs?: number;
  debounceMs?: number;
  drainTimeoutMs?: number;
  listChangedDebounceMs?: number;
  stderr?: "ignore" | "inherit";
  signal?: AbortSignal;
  onError?(serverName: string, error: unknown): void;
  onConfigError?(error: unknown): void;
  activity?: HostActivity;
}

interface CatalogEntry {
  readonly name: string;
  readonly config: McpServerConfig;
  executor: McpExecutor | null;
  dead: boolean;
  deadError: unknown;
}

function validateServers(value: unknown): McpServers {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("MCP config must be an object");
  }
  const servers: McpServers = {};
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`MCP server "${name}" config must be an object`);
    }
    const entry = raw as Record<string, unknown>;
    const command = entry.command;
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      !command.every((part) => typeof part === "string")
    ) {
      throw new Error(`MCP server "${name}" needs a non-empty command array`);
    }
    let env: Record<string, string> | undefined;
    if (entry.env !== undefined) {
      if (
        typeof entry.env !== "object" ||
        entry.env === null ||
        Array.isArray(entry.env)
      ) {
        throw new Error(`MCP server "${name}" env must be an object`);
      }
      env = {};
      for (const [key, val] of Object.entries(entry.env)) {
        if (typeof val !== "string") {
          throw new Error(`MCP server "${name}" env values must be strings`);
        }
        env[key] = val;
      }
    }
    if (entry.cwd !== undefined && typeof entry.cwd !== "string") {
      throw new Error(`MCP server "${name}" cwd must be a string`);
    }
    if (entry.enabled !== undefined && typeof entry.enabled !== "boolean") {
      throw new Error(`MCP server "${name}" enabled must be a boolean`);
    }
    servers[name] = {
      command: [...(command as string[])],
      ...(env !== undefined ? { env } : {}),
      ...(entry.cwd !== undefined ? { cwd: entry.cwd as string } : {}),
      ...(entry.enabled !== undefined
        ? { enabled: entry.enabled as boolean }
        : {}),
    };
  }
  return servers;
}

function compareNames(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

async function closeExecutor(
  executor: McpExecutor | null | undefined,
): Promise<void> {
  if (!executor) return;
  await executor.close().catch(() => {});
}

export async function startMcpServers(
  servers: McpServers,
  options: StartMcpOptions = {},
): Promise<McpExecutor[]> {
  const entries = Object.entries(servers).filter(
    ([, config]) => config.enabled !== false,
  );
  const started = await Promise.all(
    entries.map(async ([name, config]) => {
      try {
        return await startMcpServer(name, config, { activity: options.activity });
      } catch (error) {
        options.onError?.(name, error);
        return null;
      }
    }),
  );
  return started.filter((executor): executor is McpExecutor => executor !== null);
}

export async function startMcpCatalog(
  options: StartMcpCatalogOptions,
): Promise<McpCatalog> {
  const current = new Map<string, CatalogEntry>();
  const listeners = new Set<() => void>();
  let watcher: ConfigWatcher | null = null;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const notify = (): void => {
    if (closing) return;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {}
    }
  };

  const handleDead = (entry: CatalogEntry, error: unknown): void => {
    if (entry.dead || closing) return;
    entry.dead = true;
    entry.deadError = error;
    if (current.get(entry.name) === entry) {
      current.delete(entry.name);
      notify();
      options.onError?.(entry.name, error);
    }
    void closeExecutor(entry.executor);
  };

  const reconcile = async (servers: McpServers): Promise<void> => {
    if (closing || options.signal?.aborted) return;
    const desired = Object.entries(servers)
      .filter(([, config]) => config.enabled !== false)
      .sort(([a], [b]) => compareNames(a, b));
    const desiredByName = new Map(desired);
    let changed = false;
    for (const [name, existing] of [...current.entries()]) {
      if (desiredByName.has(name)) continue;
      current.delete(name);
      changed = true;
      await closeExecutor(existing.executor);
    }
    for (const [name, config] of desired) {
      if (closing || options.signal?.aborted) break;
      const existing = current.get(name);
      if (existing && isDeepStrictEqual(existing.config, config)) continue;
      const entry: CatalogEntry = {
        name,
        config,
        executor: null,
        dead: false,
        deadError: undefined,
      };
      try {
        const executor = await startMcpServer(name, config, {
          activity: options.activity,
          ...(options.drainTimeoutMs !== undefined
            ? { drainTimeoutMs: options.drainTimeoutMs }
            : {}),
          ...(options.listChangedDebounceMs !== undefined
            ? { listChangedDebounceMs: options.listChangedDebounceMs }
            : {}),
          stderr: options.stderr,
          signal: options.signal,
          onToolsChanged: () => {
            if (!entry.dead && current.get(name) === entry) notify();
          },
          onError: (error) => options.onError?.(name, error),
          onDead: (error) => handleDead(entry, error),
        });
        entry.executor = executor;
        if (closing || options.signal?.aborted) {
          await closeExecutor(executor);
          break;
        }
        if (entry.dead) {
          await closeExecutor(executor);
          options.onError?.(
            name,
            entry.deadError ?? new Error(`mcp server ${name} stopped`),
          );
          continue;
        }
        current.set(name, entry);
        changed = true;
        if (existing) {
          await closeExecutor(existing.executor);
        }
      } catch (error) {
        options.onError?.(name, error);
      }
    }
    if (changed) notify();
  };

  const doReload = async (): Promise<void> => {
    if (closing || options.signal?.aborted) return;
    let servers: McpServers;
    try {
      servers = validateServers(await options.readConfig());
    } catch (error) {
      emitHostActivity(options.activity, {
        type: "host.config_reload_failed",
        outcome: "invalid_config",
      });
      options.onConfigError?.(error);
      return;
    }
    try {
      await reconcile(servers);
    } catch (error) {
      emitHostActivity(options.activity, {
        type: "host.config_reload_failed",
        outcome: "reload_failed",
      });
      options.onConfigError?.(error);
      return;
    }
    if (!closing && !options.signal?.aborted) {
      emitHostActivity(options.activity, { type: "host.config_reloaded" });
    }
  };

  const reload = (): Promise<void> => {
    if (closing) return Promise.resolve();
    const run = chain.then(doReload);
    chain = run.catch(() => {});
    return run;
  };

  if (options.configPath) {
    watcher = watchConfig({
      path: options.configPath,
      ...(options.pollIntervalMs !== undefined
        ? { pollIntervalMs: options.pollIntervalMs }
        : {}),
      ...(options.debounceMs !== undefined
        ? { debounceMs: options.debounceMs }
        : {}),
      onChange: () => {
        void reload().catch(() => {});
      },
    });
  }

  await reload();

  return {
    executors(): readonly McpExecutor[] {
      return [...current.values()]
        .sort((left, right) => compareNames(left.name, right.name))
        .flatMap((entry) => (entry.executor ? [entry.executor] : []));
    },
    subscribe(listener: () => void): () => void {
      if (closing) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    close(): Promise<void> {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        closing = true;
        watcher?.close();
        watcher = null;
        await chain;
        const executors = [...current.values()].map(
          (entry) => entry.executor,
        );
        current.clear();
        listeners.clear();
        await Promise.all(executors.map((executor) => closeExecutor(executor)));
      })();
      return closePromise;
    },
  };
}
