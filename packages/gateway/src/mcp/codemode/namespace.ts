import type { ToolDefinition } from "@device-mcp/core";

export interface ToolPathInfo {
  readonly tool: ToolDefinition;
  readonly namespace: string;
  readonly segments: readonly string[];
  readonly nestedSegments?: readonly string[];
}

export const CORE_NAMESPACE = "core";

function splitExplicitNamespace(name: string): string[] | undefined {
  if (name.includes(".")) {
    const parts = name.split(".").filter((part) => part.length > 0);
    if (parts.length > 1) return parts;
  }
  if (name.includes("__")) {
    const parts = name.split("__").filter((part) => part.length > 0);
    if (parts.length > 1) return parts;
  }
  return undefined;
}

export function analyzeDeviceTools(
  tools: readonly ToolDefinition[],
): ToolPathInfo[] {
  const underscoreCounts = new Map<string, number>();
  const exactNames = new Set(tools.map((tool) => tool.name));

  for (const tool of tools) {
    if (splitExplicitNamespace(tool.name)) continue;
    const idx = tool.name.indexOf("_");
    if (idx > 0 && idx < tool.name.length - 1) {
      const prefix = tool.name.slice(0, idx);
      underscoreCounts.set(prefix, (underscoreCounts.get(prefix) ?? 0) + 1);
    }
  }

  return tools.map((tool) => {
    const explicit = splitExplicitNamespace(tool.name);
    if (explicit) {
      return {
        tool,
        namespace: explicit[0]!,
        segments: explicit,
        nestedSegments: exactNames.has(explicit[0]!) ? undefined : explicit,
      };
    }

    const idx = tool.name.indexOf("_");
    if (idx > 0 && idx < tool.name.length - 1) {
      const prefix = tool.name.slice(0, idx);
      const rest = tool.name.slice(idx + 1);
      if ((underscoreCounts.get(prefix) ?? 0) >= 2 && rest.length > 0) {
        const nested = [prefix, rest];
        return {
          tool,
          namespace: prefix,
          segments: exactNames.has(prefix) ? [tool.name] : nested,
          nestedSegments: exactNames.has(prefix) ? undefined : nested,
        };
      }
    }

    return {
      tool,
      namespace: CORE_NAMESPACE,
      segments: [tool.name],
    };
  });
}

export function countNamespaces(
  tools: readonly ToolDefinition[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of analyzeDeviceTools(tools)) {
    counts[entry.namespace] = (counts[entry.namespace] ?? 0) + 1;
  }
  return counts;
}
