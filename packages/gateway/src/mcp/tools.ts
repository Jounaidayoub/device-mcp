import { z } from "zod";
import {
  createCodeModeTool,
  type CallableTool,
  type CodeModeOptions,
  type ToolEntry,
  type ToolNamespace,
} from "@device-mcp/codemode";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import type { Device, UserDevices } from "./devices";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  handler(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

const RESERVED_ROOT_NAMES = new Set(["list_devices", "search"]);
const PINNED_DEVICE_TOOLS = new Set(["bash", "read", "edit", "write"]);
const MAX_NOTICE_DEVICES = 3;
const MAX_NOTICE_FIELD_LENGTH = 48;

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

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function truncateField(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_NOTICE_FIELD_LENGTH) return compact;
  return `${compact.slice(0, MAX_NOTICE_FIELD_LENGTH - 3)}...`;
}

function quotedField(value: string): string {
  return JSON.stringify(truncateField(value));
}

function jsMemberAccess(target: string, name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
    ? `${target}.${name}`
    : `${target}[${JSON.stringify(name)}]`;
}

function toolPath(namespace: string, toolName: string): string {
  return jsMemberAccess(jsMemberAccess("tools", namespace), toolName);
}

function formatCatalogNotice(
  changes: readonly { readonly device: Device; readonly namespace: string }[],
  totalPending: number,
): string {
  const lines = changes.map(({ device, namespace }) => {
    const hasInstructions = device.tools.some(
      (tool) => tool.name === "mcp_instructions",
    );
    const instructions = hasInstructions
      ? ` For local MCP guides, call ${toolPath(namespace, "mcp_instructions")}({}).`
      : "";
    return `Catalog updated: device ${quotedField(device.name)} tools changed. Call list_devices() to check device namespace and toolCount, then use search(...) inside codemode (e.g. search({ namespace: ${JSON.stringify(namespace)} })) to find current tool names.${instructions}`;
  });
  if (totalPending > changes.length) {
    lines.push(`Catalog updated: ${totalPending - changes.length} more device(s) changed. Call list_devices() to check device namespace and toolCount, then use search(...) inside codemode to find current tool names.`);
  }
  return lines.join("\n");
}

function adaptDevicesToEntries(
  devices: UserDevices,
  namespaceById: ReadonlyMap<string, string>,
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
          return dev.call(tool.name, args, signal);
        },
      }),
    ),
  }));

  return [listDevicesTool, ...deviceNamespaces];
}

export function buildTools(
  devices: UserDevices,
  options: CodeModeOptions = {},
): ToolSpec[] {
  const online = devices.list().filter((dev) => dev.online);
  const namespaceById = assignDeviceNamespaces(online);
  const entries = adaptDevicesToEntries(devices, namespaceById);
  const tool = createCodeModeTool(entries, options);
  return [
    {
      name: tool.definition.name,
      description: tool.definition.description,
      inputSchema: codeModeInputSchema,
      async handler(args, signal) {
        const code = typeof args.code === "string" ? args.code : "";
        const pendingChanges = devices
          .list()
          .filter(
            (
              dev,
            ): dev is Device & {
              catalogChange: NonNullable<Device["catalogChange"]>;
            } => dev.online && dev.catalogChange !== undefined,
          )
          .map((device) => ({
            device,
            namespace: namespaceById.get(device.id) ?? device.id,
          }))
          .sort((left, right) => {
            const byName = compareText(left.device.name, right.device.name);
            if (byName !== 0) return byName;
            return compareText(left.device.id, right.device.id);
          });
        const selected = pendingChanges.slice(0, MAX_NOTICE_DEVICES);
        const result = await tool.execute(code, signal);
        if (selected.length === 0) return result;
        const notice = formatCatalogNotice(selected, pendingChanges.length);
        await Promise.allSettled(
          selected.map(({ device }) => device.catalogChange.acknowledge()),
        );
        return {
          ...result,
          content: [...result.content, { type: "text", text: notice }],
        };
      },
    },
  ];
}
