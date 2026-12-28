import { isDeepStrictEqual } from "node:util";
import type { ChildProcess } from "node:child_process";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import type { Tool } from "@modelcontextprotocol/client";
import { contentSchema, jsonObjectSchema, toolCallResultSchema, toolDefinitionSchema } from "@device-mcp/core";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  ToolCallContent,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import type { HostActivity } from "./activity/events.js";
import { emitHostActivity } from "./activity/observe.js";
import type { McpExecutor, McpServerConfig } from "./mcp.js";

export interface StartMcpServerOptions {
  activity?: HostActivity;
  drainTimeoutMs?: number;
  listChangedDebounceMs?: number;
  stderr?: "ignore" | "inherit";
  signal?: AbortSignal;
  onToolsChanged?(): void;
  onDead?(error: unknown): void;
  onError?(error: unknown): void;
}

const DEFAULT_DRAIN_TIMEOUT_MS = 5_000;

class ManagedStdioTransport extends StdioClientTransport {
  private closing: Promise<void> | null = null;

  override close(): Promise<void> {
    const child = (this as unknown as { _process?: ChildProcess })._process;
    this.closing ??= (async () => {
      await super.close();
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1_000);
        timer.unref();
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          child.kill("SIGKILL");
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    })();
    return this.closing;
  }
}

const mcpResultSchema = toolCallResultSchema.extend({
  content: z.array(z.unknown()).catch([]).default([]),
  structuredContent: toolCallResultSchema.shape.structuredContent.catch(undefined),
  isError: toolCallResultSchema.shape.isError.catch(undefined),
});

function toContent(blocks: readonly unknown[]): ToolCallContent[] {
  const content: ToolCallContent[] = [];
  for (const block of blocks) {
    const parsed = contentSchema.safeParse(block);
    if (parsed.success) content.push(parsed.data);
  }
  return content;
}

function mapTools(
  serverName: string,
  list: readonly Tool[],
): { tools: ToolDefinition[]; originals: Map<string, string> } {
  const originals = new Map<string, string>();
  const tools: ToolDefinition[] = [];
  for (const tool of list) {
    const prefixed = `${serverName}_${tool.name}`;
    const parsed = toolDefinitionSchema.safeParse({
      name: prefixed,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema,
    });
    if (!parsed.success) continue;
    if (originals.has(prefixed)) {
      throw new Error(`duplicate MCP tool name "${tool.name}"`);
    }
    originals.set(prefixed, tool.name);
    tools.push(parsed.data);
  }
  return { tools, originals };
}

export async function startMcpServer(
  name: string,
  config: McpServerConfig,
  options: StartMcpServerOptions = {},
): Promise<McpExecutor> {
  const activity = options.activity;
  const [command, ...args] = config.command;
  if (!command) {
    emitHostActivity(activity, {
      type: "mcp.failed",
      serverName: name,
      outcome: "start_failed",
    });
    throw new Error("command is empty");
  }
  let tools: ToolDefinition[] = [];
  let originals = new Map<string, string>();
  let ready = false;
  let closed = false;
  let closingPromise: Promise<void> | null = null;
  let activeCalls = 0;
  const drainWaiters = new Set<() => void>();
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const listChanged =
    options.onToolsChanged || options.onError
      ? {
          tools: {
            autoRefresh: true,
            ...(options.listChangedDebounceMs !== undefined
              ? { debounceMs: options.listChangedDebounceMs }
              : {}),
            onChanged(error: Error | null, updated: Tool[] | null): void {
              if (closed) return;
              if (error) {
                emitHostActivity(activity, {
                  type: "mcp.failed",
                  serverName: name,
                  outcome: "refresh_failed",
                });
                options.onError?.(error);
                return;
              }
              if (!ready || !updated) return;
              let mapped: ReturnType<typeof mapTools>;
              try {
                mapped = mapTools(name, updated);
              } catch (error) {
                options.onError?.(
                  error instanceof Error ? error : new Error(String(error)),
                );
                return;
              }
              if (isDeepStrictEqual(tools, mapped.tools)) return;
              tools = mapped.tools;
              originals = mapped.originals;
              options.onToolsChanged?.();
            },
          },
        }
      : undefined;
  const client = new Client(
    { name: "device-mcp-host", version: "0.0.0" },
    listChanged ? { listChanged } : undefined,
  );
  client.onerror = (error) => {
    if (closed) return;
    if (ready) {
      emitHostActivity(activity, {
        type: "mcp.failed",
        serverName: name,
        outcome: "transport_error",
      });
    }
    options.onError?.(error);
  };
  client.onclose = () => {
    if (closed) return;
    if (ready) {
      emitHostActivity(activity, {
        type: "mcp.failed",
        serverName: name,
        outcome: "closed",
      });
    }
    const error = new Error(`mcp server ${name} closed`);
    if (options.onDead) options.onDead(error);
    else options.onError?.(error);
  };
  const transport = new ManagedStdioTransport({
    command,
    args,
    stderr: options.stderr,
    ...(config.env ? { env: config.env } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
  });
  try {
    options.signal?.throwIfAborted();
    await client.connect(transport, { signal: options.signal });
    const instructions = client.getInstructions()?.trim();
    const server = client.getServerVersion();
    const title = server?.title?.trim();
    const description = server?.description?.trim();
    const listed = await client.listTools(undefined, { signal: options.signal });
    options.signal?.throwIfAborted();
    const mapped = mapTools(name, listed.tools);
    tools = mapped.tools;
    originals = mapped.originals;
    ready = true;
    emitHostActivity(activity, { type: "mcp.started", serverName: name, toolCount: tools.length });
    const notifyDrained = (): void => {
      if (activeCalls !== 0) return;
      for (const wake of drainWaiters) wake();
      drainWaiters.clear();
    };
    const waitForDrain = async (): Promise<void> => {
      if (activeCalls === 0 || drainTimeoutMs <= 0) return;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout>;
        const wake = (): void => {
          clearTimeout(timer);
          drainWaiters.delete(wake);
          resolve();
        };
        timer = setTimeout(() => {
          drainWaiters.delete(wake);
          resolve();
        }, drainTimeoutMs);
        drainWaiters.add(wake);
      });
    };
    return {
      name,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(instructions ? { instructions } : {}),
      get tools() {
        return tools;
      },
      async execute(toolName, toolArgs, signal) {
        if (closed) {
          throw new Error(`mcp server ${name} is closed`);
        }
        const original = originals.get(toolName);
        if (original === undefined) {
          throw new Error(`unknown tool ${toolName}`);
        }
        activeCalls += 1;
        try {
          const result = await client.callTool(
            { name: original, arguments: toolArgs },
            signal ? { signal } : undefined,
          );
          const parsed = mcpResultSchema.safeParse(result);
          if (!parsed.success) throw new Error("Invalid MCP tool result");
          const { content, structuredContent, isError } = parsed.data;
          return {
            content: toContent(content),
            ...(structuredContent !== undefined ? { structuredContent } : {}),
            ...(isError !== undefined ? { isError } : {}),
          };
        } finally {
          activeCalls -= 1;
          notifyDrained();
        }
      },
      close() {
        if (closingPromise) return closingPromise;
        closed = true;
        closingPromise = (async () => {
          await waitForDrain();
          await client.close().catch(() => {});
          await transport.close().catch(() => {});
          emitHostActivity(activity, { type: "mcp.stopped", serverName: name });
        })();
        return closingPromise;
      },
    };
  } catch (error) {
    closed = true;
    emitHostActivity(activity, {
      type: "mcp.failed",
      serverName: name,
      outcome: "start_failed",
    });
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    throw error;
  }
}
