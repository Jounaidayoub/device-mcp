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

function pathKey(segments: readonly string[]): string {
  return segments.join("\0");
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

  const candidates = tools.map((tool) => {
    const explicit = splitExplicitNamespace(tool.name);
    if (explicit) {
      return {
        tool,
        namespace: explicit[0]!,
        candidate: explicit,
      };
    }

    const idx = tool.name.indexOf("_");
    if (idx > 0 && idx < tool.name.length - 1) {
      const prefix = tool.name.slice(0, idx);
      const rest = tool.name.slice(idx + 1);
      if ((underscoreCounts.get(prefix) ?? 0) >= 2 && rest.length > 0) {
        return {
          tool,
          namespace: prefix,
          candidate: [prefix, rest],
        };
      }
    }

    return {
      tool,
      namespace: CORE_NAMESPACE,
      candidate: undefined,
    };
  });

  const fullPathCounts = new Map<string, number>();
  const prefixPaths = new Set<string>();

  for (const entry of candidates) {
    if (!entry.candidate) continue;
    if (
      exactNames.has(entry.candidate[0]!) ||
      entry.candidate.includes("__proto__")
    ) {
      continue;
    }
    const key = pathKey(entry.candidate);
    fullPathCounts.set(key, (fullPathCounts.get(key) ?? 0) + 1);
    for (let i = 1; i < entry.candidate.length; i++) {
      prefixPaths.add(pathKey(entry.candidate.slice(0, i)));
    }
  }

  return candidates.map(({ tool, namespace, candidate }) => {
    if (!candidate) {
      return {
        tool,
        namespace,
        segments: [tool.name],
      };
    }

    const key = pathKey(candidate);
    const hasTopCollision =
      exactNames.has(candidate[0]!) || candidate.includes("__proto__");
    const hasDuplicatePath = (fullPathCounts.get(key) ?? 0) > 1;
    const isPrefixOfAnother = prefixPaths.has(key);
    let hasPrefixCollision = false;
    for (let i = 1; i < candidate.length; i++) {
      if (fullPathCounts.has(pathKey(candidate.slice(0, i)))) {
        hasPrefixCollision = true;
        break;
      }
    }

    if (
      hasTopCollision ||
      hasDuplicatePath ||
      isPrefixOfAnother ||
      hasPrefixCollision
    ) {
      return {
        tool,
        namespace,
        segments: [tool.name],
      };
    }

    return {
      tool,
      namespace,
      segments: candidate,
      nestedSegments: candidate,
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
