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
import { CODE_MODE_USAGE_HINT } from "./guide";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  handler(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

const RESERVED_ROOT_NAMES = new Set(["list_devices", "search"]);
const PINNED_DEVICE_TOOLS = new Set([
  "bash",
  "read",
  "edit",
  "write",
  "mcp_instructions",
]);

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

function adaptDevicesToEntries(devices: UserDevices): ToolEntry[] {
  const all = devices.list();
  const online = all.filter((dev) => dev.online);
  const namespaceById = assignDeviceNamespaces(online);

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
  const entries = adaptDevicesToEntries(devices);
  const tool = createCodeModeTool(entries, options);
  return [
    {
      name: tool.definition.name,
      description: `${tool.definition.description}\n\n${CODE_MODE_USAGE_HINT}`,
      inputSchema: codeModeInputSchema,
      async handler(args, signal) {
        const code = typeof args.code === "string" ? args.code : "";
        return tool.execute(code, signal);
      },
    },
  ];
}
