import { z } from "zod";
import {
  createCodeModeTool,
  type CallableTool,
  type ToolEntry,
  type ToolNamespace,
} from "@device-mcp/codemode";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import type { ActivityOutcome, GatewayActivity } from "../activity/events";
import type { GatewayConfig } from "../env.js";
import type { Device, DeviceCallContext, UserDevices } from "./devices";
import { CODE_MODE_USAGE_HINT } from "./guide";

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

const RESERVED_ROOT_NAMES = new Set(["list_devices", "search"]);
const PINNED_DEVICE_TOOLS = new Set([
  "bash",
  "read",
  "edit",
  "write",
  "mcp_instructions",
]);
const MAX_NOTICE_DEVICES = 3;
const MAX_NOTICE_NAME_CHARS = 48;

const codeModeInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Plain JavaScript program to execute in the confined Code Mode runtime.",
    ),
});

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

function adaptDevicesToEntries(
  devices: UserDevices,
  namespaceById: ReadonlyMap<string, string>,
  context?: DeviceCallContext,
): ToolEntry[] {
  const all = devices.list();
  const online = all.filter((dev) => dev.online);

  const listDevicesTool: CallableTool = {
    name: "list_devices",
    description:
      "List all registered devices for this account with id, name, platform, online status, toolCount, and tools namespace key.",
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
        }));
      return {
        content: [{ type: "text", text: JSON.stringify(items) }],
        structuredContent: { devices: items },
      };
    },
  };

  const deviceNamespaces: ToolNamespace[] = online.map((dev) => ({
    name: namespaceById.get(dev.id) ?? dev.id,
    description: `${dev.platform}, online, id: ${dev.id}`,
    tools: dev.tools.map(
      (tool): CallableTool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(PINNED_DEVICE_TOOLS.has(tool.name) ? { pinned: true } : {}),
        execute(args, signal) {
          return dev.call(tool.name, args, signal, context);
        },
      }),
    ),
  }));

  return [listDevicesTool, ...deviceNamespaces];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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
    const hasInstructions = device.tools.some(
      (tool) => tool.name === "mcp_instructions",
    );
    const instructions = hasInstructions
      ? `, and local MCP guides via ${memberAccess(memberAccess("tools", namespace), "mcp_instructions")}({})`
      : "";
    return `Catalog changed: device ${JSON.stringify(sanitizeNoticeName(device.name))} tools updated (now ${device.tools.length} ${device.tools.length === 1 ? "tool" : "tools"}). Current tools remain discoverable via await tools.list_devices() and search({ namespace: ${JSON.stringify(namespace)} })${instructions}.`;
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
  const entries = adaptDevicesToEntries(devices, namespaceById);
  const tool = createCodeModeTool(entries, options.codemode);
  const ownerId = options.ownerId ?? "";
  const oauthAppId = options.oauthAppId;
  const activity = options.activity;
  return [
    {
      name: tool.definition.name,
      description: `${tool.definition.description}\n\n${CODE_MODE_USAGE_HINT}`,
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
          const runEntries = adaptDevicesToEntries(devices, namespaceById, {
            executionId,
            oauthAppId,
          });
          const runTool = createCodeModeTool(runEntries, options.codemode);
          result = await runTool.execute(code, signal);
        } catch (error) {
          const endedAt = Date.now();
          activity?.publish({
            type: "execution.ended",
            at: endedAt,
            ownerId,
            executionId,
            oauthAppId,
            outcome: signal.aborted ? "cancelled" : "failed",
            detail: activity.capture.errors && error instanceof Error ? error.message : undefined,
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
