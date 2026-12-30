import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { createCodingTools } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/index.js";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import {
  ToolExecutionError,
  ToolNotFoundError,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  DeviceMcpServerInfo,
  JsonObject,
  ToolCallContent,
  ToolCallInput,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import type { CallOutcome, HostActivity } from "./activity/events.js";
import { gatewayDisconnectReason } from "./activity/events.js";
import { emitHostActivity } from "./activity/observe.js";
import type { McpCatalog, McpExecutor } from "./mcp.js";

export interface DeviceHostOptions {
  id: string;
  name: string;
  cwd?: string;
  mcp?: McpExecutor[];
  mcpCatalog?: McpCatalog;
  maxInlineOutputBytes?: number;
  spillDir?: string;
  activity?: HostActivity;
}

export const DEFAULT_MAX_INLINE_OUTPUT_BYTES = 65_536;

const MCP_INSTRUCTIONS_TOOL = "mcp_instructions";
const instructionsServer = z.string().trim().optional();
const MCP_INSTRUCTIONS_MAX_CHARS = 4_000;
const MCP_INSTRUCTIONS_SUMMARY_MAX_CHARS = 160;
const MCP_INSTRUCTIONS_TITLE_MAX_CHARS = 80;
const MCP_INSTRUCTIONS_DESCRIPTION_MAX_CHARS = 160;
const MCP_INSTRUCTIONS_DESCRIPTION_MAX_NAMES = 6;
const MCP_INSTRUCTIONS_NAME_MAX_CHARS = 40;

function truncateWithEllipsis(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(0, maxChars - 3)).join("")}...`;
}

function sanitizeOneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

function firstLine(text: string): string {
  return sanitizeOneLine(text.split(/[\r\n]/, 1)[0] ?? "");
}

export interface DeviceHost {
  readonly info: DeviceInfo;
  describe(): Promise<DeviceInfo>;
  subscribe(listener: (info: DeviceInfo) => void): () => void;
  execute(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
  close?(): Promise<void> | void;
}

function failedCallOutcome(error: unknown, signal?: AbortSignal): CallOutcome {
  if (error instanceof ToolNotFoundError) return "not_found";
  const cause = error instanceof ToolExecutionError ? error.cause : error;
  if (
    signal?.aborted &&
    (cause === signal.reason ||
      (cause instanceof Error &&
        (cause.name === "AbortError" || cause.message === "Operation aborted")))
  ) {
    return signal.reason === gatewayDisconnectReason ? "interrupted" : "cancelled";
  }
  return "failed";
}

function toToolCallResult(result: AgentToolResult): ToolCallResult {
  const content: ToolCallContent[] = result.content.map((item: ToolCallContent) =>
    item.type === "image"
      ? { type: "image", data: item.data, mimeType: item.mimeType }
      : { type: "text", text: item.text },
  );
  return {
    content,
    ...(result.isError !== undefined ? { isError: result.isError } : {}),
  };
}

function spillLargeTextResult(
  result: ToolCallResult,
  maxBytes: number,
  callId: string,
  deviceName: string,
  spillDir?: string,
): ToolCallResult {
  const textBlocks = result.content.filter(
    (item): item is Extract<ToolCallContent, { type: "text" }> =>
      item.type === "text",
  );
  if (textBlocks.length === 0) return result;
  const fullText = textBlocks.map((item) => item.text).join("\n");
  const totalBytes = Buffer.byteLength(fullText, "utf8");
  if (totalBytes <= maxBytes) return result;
  const preview = Buffer.from(fullText, "utf8").subarray(0, maxBytes).toString("utf8");
  const safeId = callId.replace(/[^a-zA-Z0-9_-]/g, "_") || "output";
  let footer = `\n\n[Output truncated: ${totalBytes} bytes total (showing first ${maxBytes} bytes).`;
  try {
    const dir = spillDir ?? path.join(os.tmpdir(), "device-mcp-output");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const filePath = path.join(dir, `${safeId}.txt`);
    fs.writeFileSync(filePath, fullText, { encoding: "utf8", mode: 0o600 });
    footer += ` Full output saved to ${filePath} on ${deviceName}. Read or slice that file to inspect more.]`;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    footer += ` Full output could not be saved: ${reason}.]`;
  }
  const nonText = result.content.filter((item) => item.type !== "text");
  return {
    ...result,
    content: [{ type: "text", text: preview + footer }, ...nonText],
  };
}

interface McpServerEntry {
  executor: McpExecutor;
  instructions: string | undefined;
  title: string;
  description: string;
  summary: string;
}

interface HostSnapshot {
  info: DeviceInfo;
  servers: McpServerEntry[];
  mcpByName: Map<string, McpExecutor>;
}

function buildSnapshot(
  id: string,
  name: string,
  platform: string,
  baseDefinitions: readonly ToolDefinition[],
  builtInNames: ReadonlySet<string>,
  executors: readonly McpExecutor[],
): HostSnapshot {
  const definitions: ToolDefinition[] = [...baseDefinitions];
  const servers = executors.map((executor) => {
    const instructions = executor.instructions?.trim() || undefined;
    const title = executor.title
      ? truncateWithEllipsis(
          sanitizeOneLine(executor.title),
          MCP_INSTRUCTIONS_TITLE_MAX_CHARS,
        )
      : "";
    const description = executor.description
      ? truncateWithEllipsis(
          sanitizeOneLine(executor.description),
          MCP_INSTRUCTIONS_DESCRIPTION_MAX_CHARS,
        )
      : "";
    const summary = instructions
      ? truncateWithEllipsis(
          firstLine(instructions),
          MCP_INSTRUCTIONS_SUMMARY_MAX_CHARS,
        )
      : "";
    return { executor, instructions, title, description, summary };
  });
  if (servers.length > 0) {
    const names = servers
      .slice(0, MCP_INSTRUCTIONS_DESCRIPTION_MAX_NAMES)
      .map(({ executor }) =>
        truncateWithEllipsis(
          sanitizeOneLine(executor.name),
          MCP_INSTRUCTIONS_NAME_MAX_CHARS,
        ),
      )
      .join(", ");
    const remaining = servers.length - MCP_INSTRUCTIONS_DESCRIPTION_MAX_NAMES;
    const namesText = remaining > 0 ? `${names}, +${remaining} more` : names;
    definitions.push({
      name: MCP_INSTRUCTIONS_TOOL,
      description: `Local MCP server guides on this device (${namesText}). Call {} to list servers, {server} to read instructions.`,
      inputSchema: {
        type: "object",
        properties: {
          server: {
            type: "string",
            description:
              "Local MCP server name to read instructions for. Omit to list all proxied servers.",
          },
        },
      },
    });
  }
  const reserved = new Set([MCP_INSTRUCTIONS_TOOL]);
  const mcpByName = new Map<string, McpExecutor>();
  const toolsByExecutor = new Map<McpExecutor, string[]>();
  for (const executor of executors) {
    const registered: string[] = [];
    for (const definition of executor.tools) {
      if (
        builtInNames.has(definition.name) ||
        mcpByName.has(definition.name) ||
        reserved.has(definition.name)
      ) {
        continue;
      }
      mcpByName.set(definition.name, executor);
      definitions.push(definition);
      registered.push(definition.name);
    }
    toolsByExecutor.set(executor, registered);
  }
  const mcpServers: DeviceMcpServerInfo[] = servers.map(
    ({ executor, instructions, title, description, summary }) => ({
      name: executor.name,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      hasInstructions: Boolean(instructions),
      ...(instructions && summary ? { instructionsSummary: summary } : {}),
      tools: toolsByExecutor.get(executor) ?? [],
    }),
  );
  return {
    info: { id, name, platform, tools: definitions, mcpServers },
    servers,
    mcpByName,
  };
}

function readInstructions(
  servers: readonly McpServerEntry[],
  args: JsonObject,
): ToolCallResult {
  const serverArg = instructionsServer.safeParse(args.server);
  if (!serverArg.success) {
    return {
      content: [{ type: "text", text: "Expected server to be a string." }],
      isError: true,
    };
  }
  const requested = serverArg.data;
  if (!requested) {
    const items = servers.map(
      ({ executor, title, description, summary, instructions }) => ({
        name: executor.name,
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        hasInstructions: Boolean(instructions),
        ...(instructions ? { summary } : {}),
      }),
    );
    return {
      content: [{ type: "text", text: JSON.stringify(items) }],
      structuredContent: { servers: items },
    };
  }
  const server = servers.find(({ executor }) => executor.name === requested);
  if (!server) {
    const names = servers.map(({ executor }) => executor.name).join(", ");
    return {
      content: [
        {
          type: "text",
          text: `Unknown MCP server "${requested}". Known servers: ${names}.`,
        },
      ],
      isError: true,
    };
  }
  if (!server.instructions) {
    return {
      content: [
        {
          type: "text",
          text: `MCP server "${requested}" does not publish instructions.`,
        },
      ],
    };
  }
  const chars = Array.from(server.instructions);
  const text =
    chars.length > MCP_INSTRUCTIONS_MAX_CHARS
      ? `${chars.slice(0, MCP_INSTRUCTIONS_MAX_CHARS).join("")}\n\n[Instructions truncated: showing first ${MCP_INSTRUCTIONS_MAX_CHARS} of ${chars.length} characters.]`
      : server.instructions;
  return { content: [{ type: "text", text }] };
}

export function createDeviceHost(options: DeviceHostOptions): DeviceHost {
  const cwd = options.cwd ?? process.cwd();
  const maxInlineOutputBytes =
    options.maxInlineOutputBytes ?? DEFAULT_MAX_INLINE_OUTPUT_BYTES;
  if (!Number.isSafeInteger(maxInlineOutputBytes) || maxInlineOutputBytes <= 0) {
    throw new Error("maxInlineOutputBytes must be a positive integer");
  }
  const spillDir = options.spillDir?.trim();
  if (options.spillDir !== undefined && !spillDir) {
    throw new Error("spillDir must be a non-empty path");
  }
  const tools = createCodingTools(cwd);
  const byName = new Map(tools.map((tool) => [tool.name, tool] as const));
  const baseDefinitions: ToolDefinition[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as JsonObject,
  }));
  const builtInNames = new Set(byName.keys());
  const platform = process.platform;
  const mcpCatalog = options.mcpCatalog;
  const activity = options.activity;
  const staticExecutors = options.mcp ?? [];
  const currentExecutors = (): readonly McpExecutor[] =>
    mcpCatalog ? mcpCatalog.executors() : staticExecutors;
  let snapshot = buildSnapshot(
    options.id,
    options.name,
    platform,
    baseDefinitions,
    builtInNames,
    currentExecutors(),
  );
  const listeners = new Set<(info: DeviceInfo) => void>();
  let closed = false;
  let unsubscribeCatalog: (() => void) | null = null;
  const rebuild = (): void => {
    if (closed) return;
    const next = buildSnapshot(
      options.id,
      options.name,
      platform,
      baseDefinitions,
      builtInNames,
      currentExecutors(),
    );
    const changed =
      !isDeepStrictEqual(snapshot.info.tools, next.info.tools) ||
      !isDeepStrictEqual(snapshot.info.mcpServers, next.info.mcpServers);
    snapshot = next;
    if (!changed) return;
    emitHostActivity(activity, {
      type: "mcp.catalog_changed",
      toolCount: next.info.tools.length,
    });
    for (const listener of [...listeners]) {
      try {
        listener(next.info);
      } catch {}
    }
  };
  if (mcpCatalog) {
    unsubscribeCatalog = mcpCatalog.subscribe(rebuild);
  }
  const invoke: DeviceHost["execute"] = async (input, signal) => {
    const current = snapshot;
    if (current.servers.length > 0 && input.name === MCP_INSTRUCTIONS_TOOL) {
      return readInstructions(current.servers, input.arguments);
    }
    const proxied = current.mcpByName.get(input.name);
    if (proxied) {
      try {
        const res = await proxied.execute(input.name, input.arguments, signal);
        return spillLargeTextResult(
          res,
          maxInlineOutputBytes,
          input.id,
          options.name,
          spillDir,
        );
      } catch (error) {
        throw new ToolExecutionError(input.id, input.name, error);
      }
    }
    const tool = byName.get(input.name);
    if (!tool) {
      throw new ToolNotFoundError(input.name);
    }
    try {
      const result = await tool.execute(input.id, input.arguments, signal);
      return spillLargeTextResult(
        toToolCallResult(result),
        maxInlineOutputBytes,
        input.id,
        options.name,
        spillDir,
      );
    } catch (error) {
      throw new ToolExecutionError(input.id, input.name, error);
    }
  };
  emitHostActivity(activity, { type: "host.started" });
  return {
    get info(): DeviceInfo {
      return snapshot.info;
    },
    async describe(): Promise<DeviceInfo> {
      return snapshot.info;
    },
    subscribe(listener: (info: DeviceInfo) => void): () => void {
      if (closed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async execute(input, signal) {
      if (!activity) return invoke(input, signal);
      const started = performance.now();
      const call = {
        callId: input.id,
        toolName: input.name,
        operation: input.name === MCP_INSTRUCTIONS_TOOL ? "discovery" : "device",
      } as const;
      emitHostActivity(activity, {
        ...call,
        type: "call.started",
        arguments: activity.capture.arguments ? input.arguments : undefined,
      });
      try {
        const result = await invoke(input, signal);
        emitHostActivity(activity, {
          ...call,
          type: "call.ended",
          durationMs: performance.now() - started,
          outcome: result.isError ? "tool_error" : "succeeded",
          output: activity.capture.output ? result : undefined,
          detail: activity.capture.errors && result.isError
            ? result.content.flatMap((block) => block.type === "text" ? [block.text] : [])
            : undefined,
        });
        return result;
      } catch (error) {
        emitHostActivity(activity, {
          ...call,
          type: "call.ended",
          durationMs: performance.now() - started,
          outcome: failedCallOutcome(error, signal),
          detail: activity.capture.errors && error instanceof Error
            ? error.message
            : undefined,
        });
        throw error;
      }
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      unsubscribeCatalog?.();
      unsubscribeCatalog = null;
      listeners.clear();
      try {
        if (mcpCatalog) {
          await mcpCatalog.close();
        } else {
          await Promise.all(
            staticExecutors.map((executor) => executor.close().catch(() => {})),
          );
        }
      } finally {
        emitHostActivity(activity, { type: "host.stopped" });
      }
    },
  };
}
