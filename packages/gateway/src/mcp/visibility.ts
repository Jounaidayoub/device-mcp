import { z } from "zod";
import type {
  DeviceInfo,
  DeviceMcpServerInfo,
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";

export const MCP_INSTRUCTIONS_TOOL = "mcp_instructions";

const instructionsServer = z.string().trim().optional();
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

export function formatMcpInstructionsDescription(
  servers: readonly DeviceMcpServerInfo[],
): string {
  const names = servers
    .slice(0, MCP_INSTRUCTIONS_DESCRIPTION_MAX_NAMES)
    .map((server) =>
      truncateWithEllipsis(
        sanitizeOneLine(server.name),
        MCP_INSTRUCTIONS_NAME_MAX_CHARS,
      ),
    )
    .join(", ");
  const remaining = servers.length - MCP_INSTRUCTIONS_DESCRIPTION_MAX_NAMES;
  const namesText = remaining > 0 ? `${names}, +${remaining} more` : names;
  return `Local MCP server guides on this device (${namesText}). Call {} to list servers, {server} to read instructions.`;
}

export interface FilteredDeviceTools {
  readonly tools: readonly ToolDefinition[];
  readonly visibleServers: readonly DeviceMcpServerInfo[];
  readonly filteringActive: boolean;
}

export function filterDeviceTools(
  info: DeviceInfo,
  disabledServers: ReadonlySet<string>,
): FilteredDeviceTools {
  if (!info.mcpServers) {
    return {
      tools: info.tools,
      visibleServers: [],
      filteringActive: false,
    };
  }
  if (disabledServers.size === 0) {
    return {
      tools: info.tools,
      visibleServers: info.mcpServers,
      filteringActive: false,
    };
  }
  const visibleServers: DeviceMcpServerInfo[] = [];
  const hiddenTools = new Set<string>();
  let hiddenCount = 0;
  for (const server of info.mcpServers) {
    if (disabledServers.has(server.name)) {
      hiddenCount += 1;
      for (const toolName of server.tools) {
        hiddenTools.add(toolName);
      }
    } else {
      visibleServers.push(server);
    }
  }
  if (hiddenCount === 0) {
    return {
      tools: info.tools,
      visibleServers: info.mcpServers,
      filteringActive: false,
    };
  }
  const tools: ToolDefinition[] = [];
  for (const tool of info.tools) {
    if (hiddenTools.has(tool.name)) continue;
    if (tool.name === MCP_INSTRUCTIONS_TOOL) {
      if (visibleServers.length === 0) continue;
      tools.push({
        ...tool,
        description: formatMcpInstructionsDescription(visibleServers),
      });
      continue;
    }
    tools.push(tool);
  }
  return {
    tools,
    visibleServers,
    filteringActive: true,
  };
}

export function handleFilteredMcpInstructions(
  visibleServers: readonly DeviceMcpServerInfo[],
  args: JsonObject,
): { handled: true; result: ToolCallResult } | { handled: false; server: string } {
  const serverArg = instructionsServer.safeParse(args.server);
  if (!serverArg.success) {
    return {
      handled: true,
      result: {
        content: [{ type: "text", text: "Expected server to be a string." }],
        isError: true,
      },
    };
  }
  const requested = serverArg.data;
  if (!requested) {
    const items = visibleServers.map(
      ({ name, title, description, hasInstructions, instructionsSummary }) => ({
        name,
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        hasInstructions,
        ...(hasInstructions && instructionsSummary
          ? { summary: instructionsSummary }
          : {}),
      }),
    );
    return {
      handled: true,
      result: {
        content: [{ type: "text", text: JSON.stringify(items) }],
        structuredContent: { servers: items },
      },
    };
  }
  const server = visibleServers.find((entry) => entry.name === requested);
  if (!server) {
    const names = visibleServers.map((entry) => entry.name).join(", ");
    return {
      handled: true,
      result: {
        content: [
          {
            type: "text",
            text: `Unknown MCP server "${requested}". Known servers: ${names}.`,
          },
        ],
        isError: true,
      },
    };
  }
  return { handled: false, server: requested };
}
