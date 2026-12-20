import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCodingTools } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/index.js";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import {
  isJsonObject,
  ToolExecutionError,
  ToolNotFoundError,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  JsonObject,
  ToolCallContent,
  ToolCallInput,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import type { McpExecutor } from "./mcp.js";

export interface DeviceHostOptions {
  id: string;
  name: string;
  cwd?: string;
  mcp?: McpExecutor[];
  maxInlineOutputBytes?: number;
  spillDir?: string;
}

export const DEFAULT_MAX_INLINE_OUTPUT_BYTES = 65_536;

export interface DeviceHost {
  readonly info: DeviceInfo;
  describe(): Promise<DeviceInfo>;
  execute(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
  close?(): Promise<void> | void;
}

function toToolCallResult(result: AgentToolResult): ToolCallResult {
  const content: ToolCallContent[] = result.content.map((item: ToolCallContent) =>
    item.type === "image"
      ? { type: "image", data: item.data, mimeType: item.mimeType }
      : { type: "text", text: item.text },
  );
  const structuredContent =
    result.structuredContent !== undefined &&
    isJsonObject(result.structuredContent)
      ? (result.structuredContent as Record<string, unknown>)
      : undefined;
  return {
    content,
    ...(structuredContent !== undefined ? { structuredContent } : {}),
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
  const definitions: ToolDefinition[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as JsonObject,
  }));
  const mcpByName = new Map<string, McpExecutor>();
  for (const executor of options.mcp ?? []) {
    for (const definition of executor.tools) {
      if (byName.has(definition.name) || mcpByName.has(definition.name)) {
        continue;
      }
      mcpByName.set(definition.name, executor);
      definitions.push(definition);
    }
  }
  const info: DeviceInfo = {
    id: options.id,
    name: options.name,
    platform: process.platform,
    tools: definitions,
  };
  return {
    info,
    async describe(): Promise<DeviceInfo> {
      return info;
    },
    async execute(
      input: ToolCallInput,
      signal?: AbortSignal,
    ): Promise<ToolCallResult> {
      const proxied = mcpByName.get(input.name);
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
    },
    async close(): Promise<void> {
      await Promise.all(
        (options.mcp ?? []).map((executor) => executor.close().catch(() => {})),
      );
    },
  };
}
