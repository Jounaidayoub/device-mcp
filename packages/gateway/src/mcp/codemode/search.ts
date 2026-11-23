import type { ToolDefinition } from "@device-mcp/core";
import type { Device, UserDevices } from "../devices";
import { analyzeDeviceTools, type ToolPathInfo } from "./namespace";
import {
  extractParameterNames,
  formatMemberAccess,
  renderToolSignature,
} from "./schema";

export interface SearchOptions {
  readonly device?: string;
  readonly namespace?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface SearchRequest extends SearchOptions {
  readonly query?: string;
}

export interface ToolDeviceOwner {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

export interface SearchItem {
  readonly name: string;
  readonly namespace: string;
  readonly expression: string;
  readonly signature: string;
  readonly description: string;
  readonly devices: readonly ToolDeviceOwner[];
}

export interface SearchResult {
  readonly items: readonly SearchItem[];
  readonly total: number;
  readonly remaining: number;
  readonly next: { readonly offset: number } | null;
}

interface IndexedTool {
  readonly name: string;
  readonly namespace: string;
  readonly segments: readonly string[];
  readonly tool: ToolDefinition;
  readonly devices: ToolDeviceOwner[];
  readonly nameWords: readonly string[];
  readonly namespaceWords: readonly string[];
  readonly descriptionWords: readonly string[];
  readonly parameterWords: readonly string[];
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const K1 = 1.2;
const LENGTH_NORMALIZATION = 0.75;
const BREVITY_BOOST = 0.5;
const PREFIX_WEIGHT = 0.3;

const FIELD_WEIGHTS = {
  name: 3,
  namespace: 2,
  description: 1,
  parameters: 0.3,
} as const;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function splitWords(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ss|sh|ch|x|z|us)es$/.test(word)) {
    return word.slice(0, -2);
  }
  if (word.length > 2 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

function tokenize(text: string): string[] {
  const camelMatches = text.match(/[A-Za-z0-9]*[a-z0-9][A-Z][A-Za-z0-9]*/g) ?? [];
  return splitWords(text)
    .concat(camelMatches.map((word) => word.toLowerCase()))
    .map(stem);
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0]?.trim() ?? "";
}

function deviceSelector(
  owners: readonly ToolDeviceOwner[],
  allDevices: readonly Device[],
): string {
  if (owners.length !== 1) return `device("<idOrName>")`;
  const owner = owners[0]!;
  const sameNameCount = allDevices.filter((d) => d.name === owner.name).length;
  const key = sameNameCount === 1 ? owner.name : owner.id;
  return `device(${JSON.stringify(key)})`;
}

function buildIndex(
  devices: readonly Device[],
): IndexedTool[] {
  const grouped = new Map<
    string,
    {
      info: ToolPathInfo;
      segments: readonly string[];
      nestedKey: string | undefined;
      devices: ToolDeviceOwner[];
    }
  >();

  for (const dev of devices) {
    const analyzed = analyzeDeviceTools(dev.tools);
    const owner: ToolDeviceOwner = {
      id: dev.id,
      name: dev.name,
      online: dev.online,
    };
    for (const info of analyzed) {
      const nestedKey = info.nestedSegments
        ? info.nestedSegments.join("\0")
        : undefined;
      const existing = grouped.get(info.tool.name);
      if (existing) {
        if (existing.nestedKey !== nestedKey) {
          existing.nestedKey = undefined;
          existing.segments = [info.tool.name];
        }
        if (!existing.devices.some((item) => item.id === dev.id)) {
          existing.devices.push(owner);
        }
      } else {
        grouped.set(info.tool.name, {
          info,
          segments: info.nestedSegments ?? [info.tool.name],
          nestedKey,
          devices: [owner],
        });
      }
    }
  }

  return Array.from(grouped.values())
    .sort((left, right) => compareText(left.info.tool.name, right.info.tool.name))
    .map(({ info, segments, devices: owners }) => ({
      name: info.tool.name,
      namespace: info.namespace,
      segments,
      tool: info.tool,
      devices: owners,
      nameWords: tokenize(info.tool.name),
      namespaceWords: tokenize(info.namespace),
      descriptionWords: tokenize(info.tool.description),
      parameterWords: extractParameterNames(info.tool.inputSchema).flatMap(tokenize),
    }));
}

function rankEntries(
  entries: readonly IndexedTool[],
  query: string,
): IndexedTool[] {
  const terms = tokenize(query);
  if (terms.length === 0) {
    return [...entries].sort((left, right) => compareText(left.name, right.name));
  }

  const trimmed = query.trim().toLowerCase();
  const exact = entries.filter(
    (entry) =>
      entry.name.toLowerCase() === trimmed ||
      entry.segments.join(".").toLowerCase() === trimmed,
  );
  if (exact.length > 0) {
    return exact;
  }

  const docCount = Math.max(1, entries.length);
  const avgLengths = {
    name:
      entries.reduce((sum, entry) => sum + entry.nameWords.length, 0) / docCount || 1,
    namespace:
      entries.reduce((sum, entry) => sum + entry.namespaceWords.length, 0) / docCount ||
      1,
    description:
      entries.reduce((sum, entry) => sum + entry.descriptionWords.length, 0) /
        docCount || 1,
    parameters:
      entries.reduce((sum, entry) => sum + entry.parameterWords.length, 0) / docCount ||
      1,
  };

  const postings = new Map<string, Map<number, number>>();
  entries.forEach((entry, index) => {
    const termWeights = new Map<string, number>();
    const addField = (
      words: readonly string[],
      fieldWeight: number,
      avgLength: number,
    ) => {
      const norm =
        fieldWeight /
        (1 - LENGTH_NORMALIZATION + (LENGTH_NORMALIZATION * words.length) / avgLength);
      for (const word of words) {
        termWeights.set(word, (termWeights.get(word) ?? 0) + norm);
      }
    };
    addField(entry.nameWords, FIELD_WEIGHTS.name, avgLengths.name);
    addField(entry.namespaceWords, FIELD_WEIGHTS.namespace, avgLengths.namespace);
    addField(
      entry.descriptionWords,
      FIELD_WEIGHTS.description,
      avgLengths.description,
    );
    addField(entry.parameterWords, FIELD_WEIGHTS.parameters, avgLengths.parameters);

    for (const [word, weight] of termWeights) {
      let posting = postings.get(word);
      if (!posting) {
        posting = new Map<number, number>();
        postings.set(word, posting);
      }
      posting.set(index, weight);
    }
  });

  const vocab = Array.from(postings.keys()).sort(compareText);
  const scores = new Map<number, number>();

  for (const term of terms) {
    const candidates: Array<readonly [string, number]> = [[term, 1]];
    if (term.length >= 4) {
      for (const word of vocab) {
        if (word !== term && word.startsWith(term)) {
          candidates.push([word, PREFIX_WEIGHT]);
        }
      }
    }
    const bestPerDoc = new Map<number, number>();
    for (const [word, factor] of candidates) {
      const posting = postings.get(word);
      if (!posting) continue;
      const df = posting.size;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      for (const [docIndex, weight] of posting) {
        const score = (factor * idf * weight * (K1 + 1)) / (weight + K1);
        if (score > (bestPerDoc.get(docIndex) ?? 0)) {
          bestPerDoc.set(docIndex, score);
        }
      }
    }
    for (const [docIndex, score] of bestPerDoc) {
      scores.set(docIndex, (scores.get(docIndex) ?? 0) + score);
    }
  }

  return Array.from(scores.entries())
    .map(([docIndex, score]) => {
      const entry = entries[docIndex]!;
      const nameWordCount = Math.max(1, splitWords(entry.name).length);
      return {
        entry,
        score: score * (1 + BREVITY_BOOST / nameWordCount),
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score || compareText(left.entry.name, right.entry.name),
    )
    .map(({ entry }) => entry);
}

export function searchTools(
  userDevices: UserDevices,
  request: SearchRequest = {},
): SearchResult {
  const allDevices = userDevices.list();
  const deviceFilter = request.device?.trim();
  const matchingDevices = deviceFilter
    ? allDevices.filter(
        (dev) => dev.id === deviceFilter || dev.name === deviceFilter,
      )
    : allDevices;

  const indexed = buildIndex(matchingDevices);
  const nsFilter = request.namespace?.trim().toLowerCase();
  const scoped = nsFilter
    ? indexed.filter((entry) => entry.namespace.toLowerCase() === nsFilter)
    : indexed;

  const ranked = rankEntries(scoped, request.query ?? "");
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)),
  );
  const offset = Math.max(0, Math.floor(request.offset ?? 0));
  const slice = ranked.slice(offset, offset + limit);
  const remaining = Math.max(0, ranked.length - offset - slice.length);

  const items: SearchItem[] = slice.map((entry) => {
    const base = deviceSelector(entry.devices, allDevices);
    const expression = formatMemberAccess(base, entry.segments);
    return {
      name: entry.name,
      namespace: entry.namespace,
      expression,
      signature: renderToolSignature(expression, entry.tool),
      description: firstLine(entry.tool.description),
      devices: entry.devices,
    };
  });

  return {
    items,
    total: ranked.length,
    remaining,
    next: remaining > 0 ? { offset: offset + items.length } : null,
  };
}

export const SEARCH_SIGNATURE =
  "search(query?: string | { query?: string, device?: string, namespace?: string, limit?: number, offset?: number }, opts?: { device?: string, namespace?: string, limit?: number, offset?: number }): { items: Array<{ name: string, namespace: string, expression: string, signature: string, description: string, devices: Array<{ id: string, name: string, online: boolean }> }>, total: number, remaining: number, next: { offset: number } | null }";
