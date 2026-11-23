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

export interface DeviceHostOptions {
  id: string;
  name: string;
  cwd?: string;
}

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

export function createDeviceHost(options: DeviceHostOptions): DeviceHost {
  const cwd = options.cwd ?? process.cwd();
  const tools = createCodingTools(cwd);
  const byName = new Map(tools.map((tool) => [tool.name, tool] as const));
  const definitions: ToolDefinition[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as JsonObject,
  }));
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
      const tool = byName.get(input.name);
      if (!tool) {
        throw new ToolNotFoundError(input.name);
      }
      try {
        const result = await tool.execute(input.id, input.arguments, signal);
        return toToolCallResult(result);
      } catch (error) {
        throw new ToolExecutionError(input.id, input.name, error);
      }
    },
    async close(): Promise<void> {},
  };
}
