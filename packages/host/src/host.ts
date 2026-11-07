import { homedir } from "node:os";
import {
  toolNames,
  type DeviceConnection,
  type DeviceInfo,
  type ToolCallInput,
  type ToolCallResult,
} from "@device-mcp/core";
import {
  createCodingTools,
  type AgentToolResult,
} from "@earendil-works/pi-coding-agent";

interface PiTool {
  name: string;
  prepareArguments?: (args: unknown) => unknown;
  execute: (
    toolCallId: string,
    params: never,
    signal?: AbortSignal,
    onUpdate?: (partial: AgentToolResult<unknown>) => void,
  ) => Promise<AgentToolResult<unknown>>;
}

export interface DeviceHostOptions {
  id: string;
  name?: string;
  ownerId: string;
  cwd?: string;
}

export interface DeviceHost {
  info: DeviceInfo;
  toolNames: readonly string[];
  execute(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
  describe(): Promise<DeviceInfo>;
}

export function mapAgentResult(result: AgentToolResult<unknown>): ToolCallResult {
  const content = result.content
    .filter(
      (item): item is
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string } =>
        item.type === "text" || item.type === "image",
    )
    .map((item) =>
      item.type === "text"
        ? { type: "text" as const, text: item.text }
        : { type: "image" as const, data: item.data, mimeType: item.mimeType },
    );
  const structured =
    typeof result.structuredContent === "object" &&
    result.structuredContent !== null &&
    !Array.isArray(result.structuredContent)
      ? (result.structuredContent as Record<string, unknown>)
      : undefined;
  return {
    content,
    ...(structured !== undefined ? { structuredContent: structured } : {}),
    ...(result.isError !== undefined ? { isError: result.isError } : {}),
  };
}

export function createDeviceHost(options: DeviceHostOptions): DeviceHost {
  const cwd = options.cwd ?? homedir();
  const tools = new Map<string, PiTool>();
  for (const tool of createCodingTools(cwd) as unknown as PiTool[]) {
    tools.set(tool.name, tool);
  }

  const info: DeviceInfo = {
    id: options.id,
    name: options.name ?? options.id,
    platform: process.platform,
    tools: [...toolNames],
    ownerId: options.ownerId,
  };

  return {
    info,
    toolNames: [...tools.keys()],
    async describe() {
      return info;
    },
    async execute(input, signal) {
      const tool = tools.get(input.name);
      if (!tool) {
        throw new Error(`Unknown tool: ${input.name}`);
      }
      const params = tool.prepareArguments
        ? tool.prepareArguments(input.arguments)
        : input.arguments;
      const result = await tool.execute(input.id, params as never, signal);
      return mapAgentResult(result);
    },
  };
}

export function createHostConnection(host: DeviceHost): DeviceConnection {
  return {
    describe: () => host.describe(),
    call: (input, signal) => host.execute(input, signal),
  };
}
