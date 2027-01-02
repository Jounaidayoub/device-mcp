import {
  INTERNAL_READ_SKILL_TOOL,
  MCP_INSTRUCTIONS_TOOL,
  type DeviceInfo,
  type DeviceMcpServerInfo,
  type DeviceSkillInfo,
  type ToolDefinition,
} from "@device-mcp/core";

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

export function listVisibleMcpServersPayload(
  visibleServers: readonly DeviceMcpServerInfo[],
) {
  return visibleServers.map(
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
}

export interface FilteredDeviceCapabilities {
  readonly tools: readonly ToolDefinition[];
  readonly visibleServers: readonly DeviceMcpServerInfo[];
  readonly visibleSkills: readonly DeviceSkillInfo[];
}

export function filterDeviceCapabilities(
  info: DeviceInfo,
  disabledServers: ReadonlySet<string>,
  disabledSkills: ReadonlySet<string>,
): FilteredDeviceCapabilities {
  const visibleServers: DeviceMcpServerInfo[] = [];
  const hiddenTools = new Set<string>();
  for (const server of info.mcpServers ?? []) {
    if (disabledServers.has(server.name)) {
      for (const toolName of server.tools) {
        hiddenTools.add(toolName);
      }
    } else {
      visibleServers.push(server);
    }
  }
  const tools = info.tools.filter((tool) => {
    if (tool.name === INTERNAL_READ_SKILL_TOOL) return false;
    if (tool.name === MCP_INSTRUCTIONS_TOOL) return false;
    if (hiddenTools.has(tool.name)) return false;
    return true;
  });
  const visibleSkills = (info.skills ?? []).filter(
    (skill) => !disabledSkills.has(skill.name),
  );
  return {
    tools,
    visibleServers,
    visibleSkills,
  };
}
