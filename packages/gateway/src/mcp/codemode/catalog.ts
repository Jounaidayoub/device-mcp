import type { ToolDefinition } from "@device-mcp/core";
import type { Device, UserDevices } from "../devices";
import { analyzeDeviceTools, countNamespaces } from "./namespace";
import { formatMemberAccess, renderToolSignature } from "./schema";
import { SEARCH_SIGNATURE } from "./search";

export interface CatalogListing {
  readonly name: string;
  readonly line: string;
}

export interface CatalogNamespaceSummary {
  readonly name: string;
  readonly tools: readonly string[];
  readonly entries: readonly CatalogListing[];
}

export interface CatalogSummary {
  readonly total: number;
  readonly complete: boolean;
  readonly onlineDevices: number;
  readonly totalDevices: number;
  readonly namespaces: readonly CatalogNamespaceSummary[];
}

export interface CatalogOptions {
  readonly budget?: number;
}

const CHARACTERS_PER_TOKEN = 4;
const INLINE_BUDGET = 2_000;
const DESCRIPTION_LIMIT = 140;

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
  return `- ${namespace.name} (${label})`;
}

function compactDescription(description: string): string {
  const line = description.split("\n", 1)[0]?.trim() ?? "";
  if (line.length <= DESCRIPTION_LIMIT) return line;
  return `${line.slice(0, DESCRIPTION_LIMIT - 3)}...`;
}

function deviceExpression(
  owners: readonly Device[],
  allDevices: readonly Device[],
): string {
  if (owners.length !== 1) return `device("<idOrName>")`;
  const owner = owners[0]!;
  const sameNameCount = allDevices.filter((d) => d.name === owner.name).length;
  const key = sameNameCount === 1 ? owner.name : owner.id;
  return `device(${JSON.stringify(key)})`;
}

export function summarizeCatalog(
  userDevices: UserDevices,
  options: CatalogOptions = {},
): CatalogSummary {
  const budget = options.budget ?? INLINE_BUDGET;
  const allDevices = userDevices.list();
  const onlineDevices = allDevices.filter((dev) => dev.online);

  const byTool = new Map<
    string,
    {
      namespace: string;
      segments: readonly string[];
      nestedKey: string | undefined;
      tool: ToolDefinition;
      owners: Device[];
    }
  >();

  for (const dev of onlineDevices) {
    for (const info of analyzeDeviceTools(dev.tools)) {
      const nestedKey = info.nestedSegments
        ? info.nestedSegments.join("\0")
        : undefined;
      const existing = byTool.get(info.tool.name);
      if (existing) {
        if (existing.nestedKey !== nestedKey) {
          existing.nestedKey = undefined;
          existing.segments = [info.tool.name];
        }
        if (!existing.owners.some((owner) => owner.id === dev.id)) {
          existing.owners.push(dev);
        }
      } else {
        byTool.set(info.tool.name, {
          namespace: info.namespace,
          segments: info.nestedSegments ?? [info.tool.name],
          nestedKey,
          tool: info.tool,
          owners: [dev],
        });
      }
    }
  }

  const byNamespace = new Map<
    string,
    Array<{
      name: string;
      segments: readonly string[];
      tool: ToolDefinition;
      owners: Device[];
    }>
  >();

  for (const [name, entry] of byTool) {
    const bucket = byNamespace.get(entry.namespace) ?? [];
    bucket.push({
      name,
      segments: entry.segments,
      tool: entry.tool,
      owners: entry.owners,
    });
    byNamespace.set(entry.namespace, bucket);
  }

  const namespaces = Array.from(byNamespace.entries())
    .sort(([left], [right]) => compareText(left, right))
    .map(([name, entries]) => {
      const sorted = [...entries].sort((left, right) =>
        compareText(left.name, right.name),
      );
      return {
        name,
        tools: sorted.map((entry) => entry.name),
        candidates: sorted,
        selected: [] as CatalogListing[],
        index: 0,
      };
    });

  let remaining =
    budget -
    namespaces.reduce(
      (sum, ns) =>
        sum +
        estimateTokens(
          namespaceLine({
            name: ns.name,
            tools: ns.tools,
            entries: [],
          }),
        ),
      0,
    );

  const active = new Set(namespaces);
  while (active.size > 0) {
    for (const ns of active) {
      const candidate = ns.candidates[ns.index];
      if (!candidate) {
        active.delete(ns);
        continue;
      }
      const base = deviceExpression(candidate.owners, allDevices);
      const expr = formatMemberAccess(base, candidate.segments);
      const sig = renderToolSignature(expr, candidate.tool);
      const desc = compactDescription(candidate.tool.description);
      const line = desc.length > 0 ? `  - ${sig} - ${desc}` : `  - ${sig}`;
      const tokens = estimateTokens(line);
      if (tokens > remaining) {
        active.delete(ns);
        continue;
      }
      ns.selected.push({ name: candidate.name, line });
      ns.index += 1;
      remaining -= tokens;
      if (ns.index >= ns.candidates.length) {
        active.delete(ns);
      }
    }
  }

  const summarized: CatalogNamespaceSummary[] = namespaces.map((ns) => ({
    name: ns.name,
    tools: ns.tools,
    entries: ns.selected,
  }));

  const complete = summarized.every(
    (ns) => ns.entries.length === ns.tools.length,
  );

  return {
    total: byTool.size,
    complete,
    onlineDevices: onlineDevices.length,
    totalDevices: allDevices.length,
    namespaces: summarized,
  };
}

function renderDevicesSection(allDevices: readonly Device[]): string {
  const online = allDevices.filter((dev) => dev.online);
  const offlineCount = allDevices.length - online.length;
  if (online.length === 0) {
    return offlineCount > 0
      ? `Online devices: none (${offlineCount} offline registered). Call devices() to inspect status.`
      : "Online devices: none registered. Call devices() once a device connects.";
  }
  const lines = online.map((dev) => {
    const nsCounts = countNamespaces(dev.tools);
    const nsSummary = Object.entries(nsCounts)
      .sort(([left], [right]) => compareText(left, right))
      .map(([ns, count]) => `${ns}:${count}`)
      .join(", ");
    const suffix = nsSummary.length > 0 ? `, namespaces: ${nsSummary}` : "";
    return `- ${dev.name} (id: ${dev.id}, platform: ${dev.platform}, ${dev.tools.length} tools${suffix})`;
  });
  if (offlineCount > 0) {
    lines.push(`- (${offlineCount} additional offline device${offlineCount === 1 ? "" : "s"})`);
  }
  return `Online devices:\n${lines.join("\n")}`;
}

export function renderCodeModeDescription(
  userDevices: UserDevices,
  options: CatalogOptions = {},
): string {
  const allDevices = userDevices.list();
  const summary = summarizeCatalog(userDevices, options);
  const devicesSection = renderDevicesSection(allDevices);

  const apiSection = [
    "Sandbox globals:",
    "- devices(): Array<{ id: string, name: string, platform: string, online: boolean, toolCount: number, namespaces: Record<string, number> }>",
    `- ${SEARCH_SIGNATURE}`,
    "- device(idOrName: string): callable tool and namespace object for that device",
  ].join("\n");

  const examples = [
    "Examples:",
    "1. Discover devices and tools:",
    "```js",
    'const list = devices();',
    'const found = search("read", { limit: 5 });',
    "return { devices: list, found: found.items };",
    "```",
    "2. Chain calls across two devices:",
    "```js",
    'const out = await device("dev-a").bash({ command: "uname -a" });',
    'await device("dev-b").write({ path: "/tmp/info.txt", content: String(out) });',
    "return { transferred: true, out };",
    "```",
  ].join("\n");

  if (summary.onlineDevices === 0 || summary.total === 0) {
    return [
      "Execute JavaScript against your connected devices in a confined Code Mode sandbox.",
      "",
      devicesSection,
      "",
      "No online device tools are currently available. Call devices() inside codemode to check device status.",
      "",
      apiSection,
      "",
      examples,
    ].join("\n");
  }

  const completenessNote = summary.complete
    ? "The catalog is complete. Do not guess tool names."
    : "The catalog is partial. Call search(...) before using any tool not listed below. Do not guess tool names.";

  const catalogLines = summary.namespaces.flatMap((ns) => [
    namespaceLine(ns),
    ...ns.entries.map((entry) => entry.line),
  ]);

  return [
    "Execute JavaScript against your connected devices in a confined Code Mode sandbox.",
    "",
    devicesSection,
    "",
    completenessNote,
    "",
    apiSection,
    "",
    "Catalog:",
    ...catalogLines,
    "",
    examples,
  ].join("\n");
}
