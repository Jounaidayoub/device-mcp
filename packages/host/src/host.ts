import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { createCodingTools } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/index.js";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import {
  INTERNAL_READ_SKILL_TOOL,
  MCP_INSTRUCTIONS_TOOL,
  RESERVED_HOST_TOOLS,
  ToolExecutionError,
  ToolNotFoundError,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  DeviceMcpServerInfo,
  DeviceSkillInfo,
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
import type { SkillCatalog } from "./skills.js";

export interface DeviceHostOptions {
  id: string;
  name: string;
  cwd?: string;
  mcp?: McpExecutor[];
  mcpCatalog?: McpCatalog;
  skillCatalog?: SkillCatalog;
  maxInlineOutputBytes?: number;
  spillDir?: string;
  activity?: HostActivity;
}

export const DEFAULT_MAX_INLINE_OUTPUT_BYTES = 65_536;

const instructionsArgsSchema = z.object({
  server: z.string().trim().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
});
const readSkillArgsSchema = z.object({
  skill: z.string().min(1),
  path: z.string().min(1),
});
const MCP_INSTRUCTIONS_MAX_CHARS = 4_000;
const MCP_INSTRUCTIONS_SUMMARY_MAX_CHARS = 160;
const MCP_INSTRUCTIONS_TITLE_MAX_CHARS = 80;
const MCP_INSTRUCTIONS_DESCRIPTION_MAX_CHARS = 160;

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
  skills: readonly DeviceSkillInfo[] | undefined,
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
  const mcpByName = new Map<string, McpExecutor>();
  const toolsByExecutor = new Map<McpExecutor, string[]>();
  for (const executor of executors) {
    const registered: string[] = [];
    for (const definition of executor.tools) {
      if (
        builtInNames.has(definition.name) ||
        mcpByName.has(definition.name) ||
        RESERVED_HOST_TOOLS.has(definition.name)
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
    info: {
      id,
      name,
      platform,
      tools: definitions,
      mcpServers,
      ...(skills !== undefined ? { skills: [...skills] } : {}),
    },
    servers,
    mcpByName,
  };
}

function readInstructions(
  servers: readonly McpServerEntry[],
  args: JsonObject,
): ToolCallResult {
  const parsed = instructionsArgsSchema.safeParse(args);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    const message =
      field === "offset"
        ? "Expected offset to be a non-negative integer."
        : field === "limit"
          ? "Expected limit to be a positive integer."
          : "Expected server to be a string.";
    return {
      content: [{ type: "text", text: message }],
      isError: true,
    };
  }
  const requested = parsed.data.server;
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
  const offset = parsed.data.offset ?? 0;
  const limit = parsed.data.limit ?? MCP_INSTRUCTIONS_MAX_CHARS;
  if (offset >= chars.length) {
    return {
      content: [
        {
          type: "text",
          text: `[Instructions offset ${offset} is at or beyond end of instructions (${chars.length} characters).]`,
        },
      ],
    };
  }
  const slice = chars.slice(offset, offset + limit);
  const end = offset + slice.length;
  let text = slice.join("");
  if (offset === 0 && end < chars.length) {
    text += `\n\n[Instructions truncated: showing first ${end} of ${chars.length} characters. Call again with offset=${end} to read more.]`;
  } else if (offset > 0 && end < chars.length) {
    text += `\n\n[Instructions truncated: showing characters ${offset}-${end} of ${chars.length}. Call again with offset=${end} to read more.]`;
  } else if (offset > 0) {
    text += `\n\n[Instructions slice: showing characters ${offset}-${end} of ${chars.length}.]`;
  }
  return { content: [{ type: "text", text }] };
}

async function readSkillFile(
  skillCatalog: SkillCatalog,
  args: JsonObject,
): Promise<ToolCallResult> {
  const parsed = readSkillArgsSchema.safeParse(args);
  if (!parsed.success) {
    return {
      content: [
        {
          type: "text",
          text: "Expected non-empty string arguments \"skill\" and \"path\".",
        },
      ],
      isError: true,
    };
  }
  const { skill, path: filePath } = parsed.data;
  try {
    const file = await skillCatalog.readFile(skill, filePath);
    return {
      content: [
        {
          type: "text",
          text:
            file.encoding === "utf8"
              ? file.content
              : `[Binary file ${skill}/${filePath} (${file.mimeType}, ${file.size} bytes, encoding: base64)]`,
        },
      ],
      structuredContent: {
        skill,
        path: filePath,
        content: file.content,
        encoding: file.encoding,
        mimeType: file.mimeType,
        size: file.size,
        digest: file.digest,
      },
    };
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: error instanceof Error ? error.message : String(error),
        },
      ],
      isError: true,
    };
  }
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
  const skillCatalog = options.skillCatalog;
  const activity = options.activity;
  const staticExecutors = options.mcp ?? [];
  const currentExecutors = (): readonly McpExecutor[] =>
    mcpCatalog ? mcpCatalog.executors() : staticExecutors;
  const currentSkills = (): readonly DeviceSkillInfo[] | undefined =>
    skillCatalog ? skillCatalog.skills() : undefined;
  let snapshot = buildSnapshot(
    options.id,
    options.name,
    platform,
    baseDefinitions,
    builtInNames,
    currentExecutors(),
    currentSkills(),
  );
  const listeners = new Set<(info: DeviceInfo) => void>();
  let closed = false;
  let unsubscribeCatalog: (() => void) | null = null;
  let unsubscribeSkills: (() => void) | null = null;
  const rebuild = (): void => {
    if (closed) return;
    const next = buildSnapshot(
      options.id,
      options.name,
      platform,
      baseDefinitions,
      builtInNames,
      currentExecutors(),
      currentSkills(),
    );
    const changed =
      !isDeepStrictEqual(snapshot.info.tools, next.info.tools) ||
      !isDeepStrictEqual(snapshot.info.mcpServers, next.info.mcpServers) ||
      !isDeepStrictEqual(snapshot.info.skills, next.info.skills);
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
  if (skillCatalog) {
    unsubscribeSkills = skillCatalog.subscribe(rebuild);
  }
  const invoke: DeviceHost["execute"] = async (input, signal) => {
    const current = snapshot;
    if (current.servers.length > 0 && input.name === MCP_INSTRUCTIONS_TOOL) {
      return readInstructions(current.servers, input.arguments);
    }
    if (skillCatalog && input.name === INTERNAL_READ_SKILL_TOOL) {
      return readSkillFile(skillCatalog, input.arguments);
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
        operation:
          input.name === MCP_INSTRUCTIONS_TOOL ||
          input.name === INTERNAL_READ_SKILL_TOOL
            ? "discovery"
            : "device",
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
      unsubscribeSkills?.();
      unsubscribeSkills = null;
      listeners.clear();
      try {
        const closers: Array<Promise<unknown>> = [];
        if (mcpCatalog) {
          closers.push(mcpCatalog.close());
        } else {
          for (const executor of staticExecutors) {
            closers.push(executor.close().catch(() => {}));
          }
        }
        if (skillCatalog) {
          closers.push(skillCatalog.close());
        }
        await Promise.all(closers);
      } finally {
        emitHostActivity(activity, { type: "host.stopped" });
      }
    },
  };
}
