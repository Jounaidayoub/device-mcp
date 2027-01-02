import { searchSignature, type CodeMode } from "@opencode/codemode";
import { isToolNamespace, type ToolEntry } from "./types.js";

export interface CatalogListing {
  readonly path: string;
  readonly line: string;
}

export interface CatalogNamespaceSummary {
  readonly name: string;
  readonly description?: string;
  readonly tools: readonly string[];
  readonly entries: readonly CatalogListing[];
}

export interface CatalogSummary {
  readonly total: number;
  readonly complete: boolean;
  readonly namespaces: readonly CatalogNamespaceSummary[];
}

export interface CatalogOptions {
  readonly budget?: number;
}

const CHARACTERS_PER_TOKEN = 4;
const INLINE_BUDGET = 2_000;
const DESCRIPTION_LIMIT = 200;
const JSDOC_BLOCK = new RegExp("/\\*\\*[\\s\\S]*?\\*\\/", "g");

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function estimateTokens(text: string): number {
  return Math.round(text.length / CHARACTERS_PER_TOKEN);
}

function namespaceLine(namespace: CatalogNamespaceSummary): string {
  const count =
    namespace.tools.length === 1 ? "1 tool" : `${namespace.tools.length} tools`;
  const shown = namespace.entries.length;
  const label =
    shown === namespace.tools.length
      ? count
      : shown === 0
        ? `${count}, none shown`
        : `${count}, ${shown} shown`;
  const desc =
    namespace.description !== undefined && namespace.description.length > 0
      ? ` - ${namespace.description}`
      : "";
  return `- ${namespace.name} (${label})${desc}`;
}

function compactDescription(description: string): string {
  const line = description.split("\n", 1)[0]?.trim() ?? "";
  if (line.length <= DESCRIPTION_LIMIT) return line;
  return `${line.slice(0, DESCRIPTION_LIMIT - 3)}...`;
}

function compactSignature(signature: string): string {
  return signature
    .replace(JSDOC_BLOCK, "")
    .replace(/\s+/g, " ")
    .replace(/,(\s*[}\]])/g, "$1")
    .replace(/\{\s+\}/g, "{}")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
}

function formatListing(desc: CodeMode.ToolDescription): CatalogListing {
  const text = compactDescription(desc.description);
  const suffix = text.length === 0 ? "" : ` - ${text}`;
  return {
    path: desc.path,
    line: `  - ${compactSignature(desc.signature)}${suffix}`,
  };
}

function collectMetadata(
  entries: readonly ToolEntry[],
  prefix: readonly string[] = [],
  pinned: Set<string> = new Set(),
  namespaceDescriptions: Map<string, string> = new Map(),
): {
  readonly pinned: ReadonlySet<string>;
  readonly namespaceDescriptions: ReadonlyMap<string, string>;
} {
  for (const entry of entries) {
    const next = [...prefix, entry.name];
    if (isToolNamespace(entry)) {
      if (prefix.length === 0 && entry.description !== undefined) {
        namespaceDescriptions.set(entry.name, entry.description);
      }
      collectMetadata(entry.tools, next, pinned, namespaceDescriptions);
    } else if (entry.pinned) {
      pinned.add(next.join("."));
    }
  }
  return { pinned, namespaceDescriptions };
}

export function summarizeCatalogFromRuntime(
  catalog: readonly CodeMode.ToolDescription[],
  entries: readonly ToolEntry[],
  options: CatalogOptions = {},
): CatalogSummary {
  const budget = options.budget ?? INLINE_BUDGET;
  const { pinned, namespaceDescriptions } = collectMetadata(entries);

  const grouped = new Map<string, CodeMode.ToolDescription[]>();
  for (const item of catalog) {
    const groupName = item.path.split(".", 1)[0] ?? item.path;
    const list = grouped.get(groupName) ?? [];
    list.push(item);
    grouped.set(groupName, list);
  }

  const namespaces = Array.from(grouped.entries())
    .sort(([left], [right]) => compareText(left, right))
    .map(([name, items]) => {
      const sorted = [...items].sort((left, right) => {
        const leftPinned = pinned.has(left.path) ? 0 : 1;
        const rightPinned = pinned.has(right.path) ? 0 : 1;
        if (leftPinned !== rightPinned) return leftPinned - rightPinned;
        return compareText(left.path, right.path);
      });
      const description = namespaceDescriptions.get(name);
      return {
        name,
        ...(description !== undefined ? { description } : {}),
        tools: sorted.map((item) => item.path),
        selectionOrder: sorted.filter((item) => !pinned.has(item.path)),
        selectedListings: sorted
          .filter((item) => pinned.has(item.path))
          .map(formatListing),
        selectionIndex: 0,
      };
    });

  const namespaceTokens = namespaces.reduce(
    (total, ns) =>
      total +
      estimateTokens(
        namespaceLine({
          name: ns.name,
          ...(ns.description !== undefined
            ? { description: ns.description }
            : {}),
          tools: ns.tools,
          entries: [],
        }),
      ),
    0,
  );
  const pinnedTokens = namespaces.reduce(
    (total, ns) =>
      total +
      ns.selectedListings.reduce(
        (nsTotal, listing) => nsTotal + estimateTokens(listing.line),
        0,
      ),
    0,
  );
  let remaining = Math.max(0, budget - namespaceTokens - pinnedTokens);

  const active = new Set(
    namespaces.filter((ns) => ns.selectionOrder.length > 0),
  );
  while (active.size > 0 && remaining > 0) {
    for (const ns of active) {
      const candidate = ns.selectionOrder[ns.selectionIndex];
      if (!candidate) {
        active.delete(ns);
        continue;
      }
      const line = formatListing(candidate);
      const tokens = estimateTokens(line.line);
      if (tokens > remaining) {
        active.delete(ns);
        continue;
      }
      ns.selectedListings.push(line);
      ns.selectionIndex += 1;
      remaining -= tokens;
      if (ns.selectionIndex >= ns.selectionOrder.length) {
        active.delete(ns);
      }
      if (remaining === 0) break;
    }
  }

  const summarized: CatalogNamespaceSummary[] = namespaces.map((ns) => ({
    name: ns.name,
    ...(ns.description !== undefined ? { description: ns.description } : {}),
    tools: ns.tools,
    entries: ns.selectedListings,
  }));

  const complete = summarized.every(
    (ns) => ns.entries.length === ns.tools.length,
  );

  return {
    total: catalog.length,
    complete,
    namespaces: summarized,
  };
}

export function renderCatalogDescription(summary: CatalogSummary): string {
  const baseGuidance = [
    "Run plain JavaScript in a confined Code Mode runtime (no code fence or wrapper) to call `tools` and compose results.",
    "No imports, `fetch`, filesystem access, or timers (`setTimeout`/sleep); use `tools` for all external access.",
    'Use exact tool paths and signatures; preserve bracket notation such as `tools.<namespace>["tool-name"](input)`.',
    "Prefer an explicit `return` (otherwise the final expression is returned).",
    "Await calls that matter (pending calls stop on exit); run independent calls with `Promise.allSettled`.",
  ];

  if (summary.total === 0) {
    return [
      ...baseGuidance,
      "",
      "No Code Mode tools are currently available.",
    ].join("\n");
  }

  const catalogHeader = summary.complete
    ? "The catalog is complete. Do not guess tool names."
    : [
        "The catalog is partial. Find unlisted tools with `search(...)` before calling them; do not guess tool names. Write each result's `path` directly as code (e.g. `await tools.ns.tool_name({ ... })`), not `tools[path]`.",
        "",
        `- ${searchSignature}`,
      ].join("\n");

  const catalogLines = summary.namespaces.flatMap((ns) => [
    namespaceLine(ns),
    ...ns.entries.map((entry) => entry.line),
  ]);

  return [
    ...baseGuidance,
    "",
    catalogHeader,
    "",
    "## Available tools (call only inside `codemode`)",
    "",
    ...catalogLines,
  ].join("\n");
}
