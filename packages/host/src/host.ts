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
          return await proxied.execute(input.name, input.arguments, signal);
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
        return toToolCallResult(result);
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
