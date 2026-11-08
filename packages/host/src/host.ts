import { createCodingTools } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { errorResult, isJsonObject, isToolName } from "@device-mcp/core";
import type {
  DeviceInfo,
  ToolCallContent,
  ToolCallInput,
  ToolCallResult,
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
}

function toToolCallResult(result: AgentToolResult): ToolCallResult {
  const content: ToolCallContent[] = result.content.map((item) =>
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
  const toolNames = tools.map((tool) => tool.name).filter(isToolName);
  const info: DeviceInfo = {
    id: options.id,
    name: options.name,
    platform: process.platform,
    tools: toolNames,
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
        return errorResult(`Unknown tool: ${input.name}`);
      }
      try {
        const result = await tool.execute(input.id, input.arguments, signal);
        return toToolCallResult(result);
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };
}
