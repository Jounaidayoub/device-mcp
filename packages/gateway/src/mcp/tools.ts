import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {
  createCodeModeTool,
  estimateTokens,
  type CallableTool,
  type ToolEntry,
  type ToolNamespace,
} from "@device-mcp/codemode";
import {
  MCP_INSTRUCTIONS_TOOL,
  type DeviceSkillInfo,
  type JsonObject,
  type ToolCallResult,
} from "@device-mcp/core";
import type { ActivityOutcome, GatewayActivity } from "../activity/events";
import type { GatewayConfig } from "../env";
import type { Device, DeviceCallContext, UserDevices } from "./devices";
import { CODE_MODE_USAGE_HINT } from "./guide";
import { skillEntryUri } from "./skillsProtocol";
import {
  formatMcpInstructionsDescription,
  listVisibleMcpServersPayload,
} from "./visibility";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType<JsonObject>;
  handler(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

export interface BuildToolsOptions extends Partial<GatewayConfig> {
  readonly ownerId?: string;
  readonly oauthAppId?: string;
  readonly activity?: GatewayActivity;
}

const RESERVED_ROOT_NAMES = new Set([
  "list_devices",
  "list_skills",
  "read_skill",
  "search",
]);
const PINNED_DEVICE_TOOLS = new Set([
  "bash",
  "read",
  "edit",
  "write",
  MCP_INSTRUCTIONS_TOOL,
]);
const MAX_NOTICE_DEVICES = 3;
const MAX_NOTICE_NAME_CHARS = 48;
const SKILLS_SECTION_TOKEN_BUDGET = 350;
const SKILLS_DESCRIPTION_MAX_CHARS = 100;
const DEFAULT_SKILL_READ_LIMIT = 16_000;

const codeModeInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Plain JavaScript program to execute in the confined Code Mode runtime.",
    ),
});

const instructionsArgsSchema = z.object({
  server: z.string().trim().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
});

const listSkillsArgsSchema = z.object({
  device: z.string().trim().optional(),
  query: z.string().trim().optional(),
});

const readSkillArgsSchema = z.object({
  name: z.string().trim().min(1),
  device: z.string().trim().optional(),
  file: z.string().trim().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
});

interface SkillEntryRef {
  readonly device: Device;
  readonly namespace: string;
  readonly skill: DeviceSkillInfo;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function truncateWithEllipsis(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(0, maxChars - 3)).join("")}...`;
}

function sanitizeOneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

function assignDeviceNamespaces(
  onlineDevices: readonly Device[],
): Map<string, string> {
  const nameCounts = new Map<string, number>();
  const onlineIds = new Set<string>();
  for (const dev of onlineDevices) {
    nameCounts.set(dev.name, (nameCounts.get(dev.name) ?? 0) + 1);
    onlineIds.add(dev.id);
  }
  const map = new Map<string, string>();
  for (const dev of onlineDevices) {
    const canUseName =
      dev.name.length > 0 &&
      !dev.name.includes(".") &&
      !RESERVED_ROOT_NAMES.has(dev.name) &&
      (nameCounts.get(dev.name) ?? 0) === 1 &&
      (!onlineIds.has(dev.name) || dev.name === dev.id);
    map.set(dev.id, canUseName ? dev.name : dev.id);
  }
  return map;
}

function collectVisibleSkills(
  onlineDevices: readonly Device[],
  namespaceById: ReadonlyMap<string, string>,
): SkillEntryRef[] {
  const out: SkillEntryRef[] = [];
  for (const device of onlineDevices) {
    const namespace = namespaceById.get(device.id) ?? device.id;
    for (const skill of device.skills ?? []) {
      out.push({ device, namespace, skill });
    }
  }
  out.sort((left, right) => {
    const byName = compareText(left.skill.name, right.skill.name);
    if (byName !== 0) return byName;
    const byNs = compareText(left.namespace, right.namespace);
    return byNs !== 0 ? byNs : compareText(left.device.id, right.device.id);
  });
  return out;
}

function matchesDeviceFilter(
  ref: { device: Device; namespace: string },
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  return (
    ref.device.id === filter ||
    ref.device.name === filter ||
    ref.namespace === filter
  );
}

function formatSkillSummarySection(skills: readonly SkillEntryRef[]): string {
  if (skills.length === 0) return "";
  const header =
    "## Available skills (load via `tools.read_skill({ name })` before matching tasks)";
  const lines: string[] = [header];
  let usedTokens = estimateTokens(header);
  let shown = 0;
  for (const ref of skills) {
    const desc = truncateWithEllipsis(
      sanitizeOneLine(ref.skill.description),
      SKILLS_DESCRIPTION_MAX_CHARS,
    );
    const line = `- ${sanitizeOneLine(ref.skill.name)} (${sanitizeOneLine(ref.namespace)}) - ${desc}`;
    const tokens = estimateTokens(line);
    if (shown > 0 && usedTokens + tokens > SKILLS_SECTION_TOKEN_BUDGET) {
      break;
    }
    lines.push(line);
    usedTokens += tokens;
    shown += 1;
  }
  const remaining = skills.length - shown;
  if (remaining > 0) {
    lines.push(
      `- ... +${remaining} more (call \`tools.list_skills()\` to browse all skills)`,
    );
  }
  return lines.join("\n");
}

function makeMcpInstructionsTool(
  dev: Device,
  getContext: () => DeviceCallContext | undefined,
): CallableTool {
  const servers = dev.mcpServers ?? [];
  return {
    name: MCP_INSTRUCTIONS_TOOL,
    description: formatMcpInstructionsDescription(servers),
    inputSchema: {
      type: "object",
      properties: {
        server: {
          type: "string",
          description:
            "Local MCP server name to read instructions for. Omit to list all visible servers.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Optional character offset when reading long instructions.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          description: "Optional maximum number of characters to return.",
        },
      },
    },
    pinned: true,
    async execute(args, signal) {
      const parsed = instructionsArgsSchema.safeParse(args);
      if (!parsed.success) {
        return {
          content: [
            { type: "text", text: "Invalid arguments for mcp_instructions." },
          ],
          isError: true,
        };
      }
      const requested = parsed.data.server;
      if (!requested) {
        const items = listVisibleMcpServersPayload(servers);
        return {
          content: [{ type: "text", text: JSON.stringify(items) }],
          structuredContent: { servers: items },
        };
      }
      if (!servers.some((entry) => entry.name === requested)) {
        const names = servers.map((entry) => entry.name).join(", ");
        return {
          content: [
            {
              type: "text",
              text: `Unknown MCP server "${requested}". Known servers: ${names}.`,
            },
          ],
          isError: true,
        };
      }
      if (dev.readMcpInstructions) {
        return dev.readMcpInstructions(requested, signal, getContext(), {
          ...(parsed.data.offset !== undefined
            ? { offset: parsed.data.offset }
            : {}),
          ...(parsed.data.limit !== undefined
            ? { limit: parsed.data.limit }
            : {}),
        });
      }
      return dev.call(MCP_INSTRUCTIONS_TOOL, args, signal, getContext());
    },
  };
}

function adaptDevicesToEntries(
  devices: UserDevices,
  namespaceById: ReadonlyMap<string, string>,
  visibleSkills: readonly SkillEntryRef[],
  getContext: () => DeviceCallContext | undefined,
): ToolEntry[] {
  const all = devices.list();
  const online = all.filter((dev) => dev.online);

  const listDevicesTool: CallableTool = {
    name: "list_devices",
    description:
      "List all registered devices for this account with id, name, platform, online status, toolCount, mcpServerCount, skillCount, and tools namespace key.",
    inputSchema: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description: "Optional device id or exact name filter.",
        },
      },
    },
    pinned: true,
    async execute(args) {
      const filter = typeof args.device === "string" ? args.device : undefined;
      const items = all
        .filter((dev) => !filter || dev.id === filter || dev.name === filter)
        .map((dev) => ({
          id: dev.id,
          name: dev.name,
          platform: dev.platform,
          online: dev.online,
          namespace: namespaceById.get(dev.id) ?? null,
          toolCount: dev.tools.length,
          mcpServerCount: dev.mcpServers?.length ?? 0,
          skillCount: dev.skills?.length ?? 0,
        }));
      return {
        content: [{ type: "text", text: JSON.stringify(items) }],
        structuredContent: { devices: items },
      };
    },
  };

  const rootTools: CallableTool[] = [listDevicesTool];

  if (visibleSkills.length > 0) {
    const listSkillsTool: CallableTool = {
      name: "list_skills",
      description:
        "List available skills across online devices with name, description, device namespace, baseDir, uri, and file manifest.",
      inputSchema: {
        type: "object",
        properties: {
          device: {
            type: "string",
            description: "Optional device id, name, or namespace filter.",
          },
          query: {
            type: "string",
            description: "Optional case-insensitive filter over skill name and description.",
          },
        },
      },
      pinned: true,
      async execute(args) {
        const parsed = listSkillsArgsSchema.safeParse(args);
        if (!parsed.success) {
          return {
            content: [{ type: "text", text: "Invalid arguments for list_skills." }],
            isError: true,
          };
        }
        const query = parsed.data.query?.toLowerCase();
        const items = visibleSkills
          .filter((ref) => matchesDeviceFilter(ref, parsed.data.device))
          .filter(
            (ref) =>
              !query ||
              ref.skill.name.toLowerCase().includes(query) ||
              ref.skill.description.toLowerCase().includes(query),
          )
          .map((ref) => ({
            name: ref.skill.name,
            description: ref.skill.description,
            deviceId: ref.device.id,
            deviceName: ref.device.name,
            namespace: ref.namespace,
            baseDir: ref.skill.baseDir,
            uri: skillEntryUri(ref.device.id, ref.skill.name),
            files: ref.skill.files.map((file) => ({
              path: file.path,
              size: file.size,
            })),
          }));
        return {
          content: [{ type: "text", text: JSON.stringify(items) }],
          structuredContent: { skills: items },
        };
      },
    };

    const readSkillTool: CallableTool = {
      name: "read_skill",
      description:
        "Read a skill's SKILL.md (or a supporting file from its manifest) on its owning device. Supports offset/limit pagination for text files.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Skill name.",
          },
          device: {
            type: "string",
            description:
              "Optional device id, name, or namespace when multiple devices expose the same skill name.",
          },
          file: {
            type: "string",
            description:
              'Relative file path inside the skill folder (defaults to "SKILL.md").',
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Optional character offset for UTF-8 text files.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            description: `Optional character limit for UTF-8 text files (default ${DEFAULT_SKILL_READ_LIMIT}).`,
          },
        },
        required: ["name"],
      },
      pinned: true,
      async execute(args, signal) {
        const parsed = readSkillArgsSchema.safeParse(args);
        if (!parsed.success) {
          return {
            content: [
              { type: "text", text: "Expected { name } string argument for read_skill." },
            ],
            isError: true,
          };
        }
        const { name, device: deviceFilter, offset = 0, limit = DEFAULT_SKILL_READ_LIMIT } =
          parsed.data;
        const filePath = parsed.data.file || "SKILL.md";
        const matches = visibleSkills.filter(
          (ref) =>
            ref.skill.name === name && matchesDeviceFilter(ref, deviceFilter),
        );
        if (matches.length === 0) {
          const available = [...new Set(visibleSkills.map((ref) => ref.skill.name))].join(", ");
          return {
            content: [
              {
                type: "text",
                text: `Unknown skill "${name}". Available skills: ${available}.`,
              },
            ],
            isError: true,
          };
        }
        if (matches.length > 1) {
          const namespaces = matches.map((ref) => ref.namespace).join(", ");
          return {
            content: [
              {
                type: "text",
                text: `Skill "${name}" exists on multiple devices (${namespaces}). Pass { device } to choose one.`,
              },
            ],
            isError: true,
          };
        }
        const selected = matches[0]!;
        if (!selected.skill.files.some((entry) => entry.path === filePath)) {
          const files = selected.skill.files.map((entry) => entry.path).join(", ");
          return {
            content: [
              {
                type: "text",
                text: `Unknown file "${filePath}" in skill "${name}". Valid files: ${files}.`,
              },
            ],
            isError: true,
          };
        }
        if (!selected.device.readSkillFile) {
          return {
            content: [
              {
                type: "text",
                text: `Device "${selected.device.name}" does not support reading skill files.`,
              },
            ],
            isError: true,
          };
        }
        const payload = await selected.device.readSkillFile(
          name,
          filePath,
          signal,
          getContext(),
        );
        const files = selected.skill.files.map((entry) => entry.path);
        if (payload.encoding === "base64") {
          const structured = {
            deviceId: selected.device.id,
            deviceName: selected.device.name,
            namespace: selected.namespace,
            name,
            baseDir: selected.skill.baseDir,
            file: filePath,
            encoding: "base64",
            mimeType: payload.mimeType,
            size: payload.size,
            digest: payload.digest,
            content: payload.content,
            files,
            truncated: false,
            totalChars: payload.content.length,
          };
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(structured),
              },
            ],
            structuredContent: structured,
          };
        }
        const chars = Array.from(payload.content);
        const totalChars = chars.length;
        const start = Math.min(offset, totalChars);
        const end = Math.min(start + limit, totalChars);
        const sliced = chars.slice(start, end).join("");
        const truncated = end < totalChars;
        const nextOffset = truncated ? end : undefined;
        const structured = {
          deviceId: selected.device.id,
          deviceName: selected.device.name,
          namespace: selected.namespace,
          name,
          baseDir: selected.skill.baseDir,
          file: filePath,
          encoding: "utf8",
          mimeType: payload.mimeType,
          size: payload.size,
          digest: payload.digest,
          content: sliced,
          files,
          truncated,
          totalChars,
          ...(nextOffset !== undefined ? { nextOffset } : {}),
        };
        const text = truncated
          ? `${sliced}\n\n[Truncated: showing chars ${start}-${end} of ${totalChars}. Call read_skill with offset: ${nextOffset} to continue.]`
          : sliced;
        return {
          content: [{ type: "text", text }],
          structuredContent: structured,
        };
      },
    };

    rootTools.push(listSkillsTool, readSkillTool);
  }

  const deviceNamespaces: ToolNamespace[] = online.map((dev) => {
    const deviceTools: CallableTool[] = dev.tools
      .filter((tool) => tool.name !== MCP_INSTRUCTIONS_TOOL)
      .map(
        (tool): CallableTool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(PINNED_DEVICE_TOOLS.has(tool.name) ? { pinned: true } : {}),
          execute(args, signal) {
            return dev.call(tool.name, args, signal, getContext());
          },
        }),
      );
    if (dev.mcpServers && dev.mcpServers.length > 0) {
      deviceTools.push(makeMcpInstructionsTool(dev, getContext));
    }
    return {
      name: namespaceById.get(dev.id) ?? dev.id,
      description: `${dev.platform}, online, id: ${dev.id}`,
      tools: deviceTools,
    };
  });

  return [...rootTools, ...deviceNamespaces];
}

function sanitizeNoticeName(name: string): string {
  const compact = name.replace(/\s+/g, " ").trim();
  return compact.length <= MAX_NOTICE_NAME_CHARS
    ? compact
    : `${compact.slice(0, MAX_NOTICE_NAME_CHARS - 3)}...`;
}

function memberAccess(target: string, name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
    ? `${target}.${name}`
    : `${target}[${JSON.stringify(name)}]`;
}

function formatCatalogNotice(
  notices: readonly { readonly device: Device }[],
  namespaceById: ReadonlyMap<string, string>,
): string {
  const lines = notices.map(({ device }) => {
    const namespace = namespaceById.get(device.id) ?? device.id;
    const hasInstructions = (device.mcpServers?.length ?? 0) > 0;
    const hasSkills = (device.skills?.length ?? 0) > 0;
    const instructions = hasInstructions
      ? `, local MCP guides via ${memberAccess(memberAccess("tools", namespace), MCP_INSTRUCTIONS_TOOL)}({})`
      : "";
    const skills = hasSkills ? ", and skills via tools.list_skills()" : "";
    return `Catalog changed: device ${JSON.stringify(sanitizeNoticeName(device.name))} updated (now ${device.tools.length} ${device.tools.length === 1 ? "tool" : "tools"}). Current tools remain discoverable via await tools.list_devices() and search({ namespace: ${JSON.stringify(namespace)} })${instructions}${skills}.`;
  });
  return lines.join("\n");
}

async function takeCatalogNotice(
  devices: UserDevices,
  namespaceById: ReadonlyMap<string, string>,
  enabled: boolean,
): Promise<string | null> {
  const notices = [...(devices.notices?.() ?? [])].sort((left, right) => {
    const byName = compareText(left.device.name, right.device.name);
    return byName !== 0 ? byName : compareText(left.device.id, right.device.id);
  });
  if (notices.length === 0) return null;
  const selected = notices.slice(0, MAX_NOTICE_DEVICES);
  const overflow = notices.length - selected.length;
  const text = !enabled
    ? null
    : [
        formatCatalogNotice(selected, namespaceById),
        ...(overflow > 0
          ? [
              `Catalog changed: ${overflow} more device(s) updated. Their tools remain discoverable via await tools.list_devices() and search(...).`,
            ]
          : []),
      ].join("\n");
  const toClear = enabled ? selected : notices;
  await Promise.allSettled(toClear.map((notice) => notice.clear()));
  return text;
}

function resultText(result: ToolCallResult): string {
  return result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function executionOutcome(
  result: ToolCallResult,
  signal: AbortSignal,
): ActivityOutcome {
  if (!result.isError) return "succeeded";
  if (signal.aborted) return "cancelled";
  if (resultText(result).startsWith("TimeoutExceeded:")) return "timed_out";
  return "failed";
}

export function buildTools(
  devices: UserDevices,
  options: BuildToolsOptions = {},
): ToolSpec[] {
  const online = devices.list().filter((dev) => dev.online);
  const namespaceById = assignDeviceNamespaces(online);
  const visibleSkills = collectVisibleSkills(online, namespaceById);
  const callContextStore = new AsyncLocalStorage<DeviceCallContext | undefined>();
  const entries = adaptDevicesToEntries(
    devices,
    namespaceById,
    visibleSkills,
    () => callContextStore.getStore(),
  );
  const tool = createCodeModeTool(entries, options.codemode);
  const ownerId = options.ownerId ?? "";
  const oauthAppId = options.oauthAppId;
  const activity = options.activity;
  const skillsSection = formatSkillSummarySection(visibleSkills);
  const description = [
    tool.definition.description,
    ...(skillsSection ? [skillsSection] : []),
    CODE_MODE_USAGE_HINT,
  ].join("\n\n");

  return [
    {
      name: tool.definition.name,
      description,
      inputSchema: codeModeInputSchema,
      async handler(args, signal) {
        const code = codeModeInputSchema.safeParse(args).data?.code ?? "";
        const executionId = crypto.randomUUID();
        const startedAt = Date.now();
        activity?.publish({
          type: "execution.started",
          at: startedAt,
          ownerId,
          executionId,
          ...(oauthAppId !== undefined ? { oauthAppId } : {}),
          ...(activity?.capture.code ? { code } : {}),
        });
        let result: ToolCallResult;
        try {
          result = await callContextStore.run(
            { executionId, oauthAppId },
            () => tool.execute(code, signal),
          );
        } catch (error) {
          const endedAt = Date.now();
          activity?.publish({
            type: "execution.ended",
            at: endedAt,
            ownerId,
            executionId,
            oauthAppId,
            outcome: signal.aborted ? "cancelled" : "failed",
            detail:
              activity?.capture.errors && error instanceof Error
                ? error.message
                : undefined,
            durationMs: endedAt - startedAt,
          });
          throw error;
        }
        const endedAt = Date.now();
        activity?.publish({
          type: "execution.ended",
          at: endedAt,
          ownerId,
          executionId,
          ...(oauthAppId !== undefined ? { oauthAppId } : {}),
          outcome: executionOutcome(result, signal),
          ...(activity?.capture.output ? { output: result } : {}),
          ...(result.isError && activity?.capture.errors
            ? { detail: resultText(result) }
            : {}),
          durationMs: endedAt - startedAt,
        });
        const notice = await takeCatalogNotice(
          devices,
          namespaceById,
          options.catalogNotices !== false,
        );
        if (!notice) return result;
        return {
          ...result,
          content: [
            ...result.content,
            {
              type: "text",
              text: `<device-mcp-notice>\n${notice}\n</device-mcp-notice>`,
            },
          ],
        };
      },
    },
  ];
}
