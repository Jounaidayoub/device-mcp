import {
  DeviceAccessError,
  DeviceNotFoundError,
  listDevices,
  routeToolCall,
  toolNames,
  type DeviceRegistry,
  type ToolName,
} from "@device-mcp/core";
import { z } from "zod";

const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

const DEVICE_TOOLS: ToolName[] = [...toolNames];

export function toolDefinitions() {
  return [
    {
      name: "list_devices",
      description: "List devices owned by the authenticated user, with online flags.",
      inputSchema: { type: "object" as const, properties: {} },
    },
    ...DEVICE_TOOLS.map((name) => ({
      name,
      description: `Run ${name} on the given device.`,
      inputSchema: {
        type: "object" as const,
        properties: {
          device: { type: "string" as const, description: "Device id" },
        },
        required: ["device"],
      },
    })),
  ];
}

function ok(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function err(
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleMcpRequest(
  registry: DeviceRegistry,
  sub: string,
  raw: unknown,
): Promise<JsonRpcResponse | null> {
  const parsed = jsonRpcRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return err(null, -32700, `Parse error: ${parsed.error.message}`);
  }
  const req: JsonRpcRequest = parsed.data;
  const id = req.id ?? null;

  switch (req.method) {
    case "initialize":
      return ok(id, {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "device-mcp-gateway", version: "0.0.0" },
        capabilities: { tools: {} },
      });
    case "notifications/initialized":
      return null;
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: toolDefinitions() });
    case "tools/call":
      return handleToolsCall(registry, sub, id, req.params);
    default:
      return err(id, -32601, `Method not found: ${req.method}`);
  }
}

async function handleToolsCall(
  registry: DeviceRegistry,
  sub: string,
  id: string | number | null,
  params: unknown,
): Promise<JsonRpcResponse> {
  const p = z
    .object({
      name: z.string(),
      arguments: z.record(z.string(), z.unknown()).optional().default({}),
    })
    .safeParse(params);
  if (!p.success) {
    return err(id, -32602, `Invalid params: ${p.error.message}`);
  }
  const { name, arguments: args } = p.data;

  try {
    if (name === "list_devices") {
      const devices = await listDevices(registry, sub);
      return ok(id, {
        content: [{ type: "text", text: JSON.stringify(devices) }],
        structuredContent: { devices },
      });
    }

    if (!DEVICE_TOOLS.includes(name as ToolName)) {
      return err(id, -32602, `Unknown tool: ${name}`);
    }

    const { device, ...toolArgs } = args as { device?: unknown } & Record<string, unknown>;
    if (typeof device !== "string" || device.length === 0) {
      return err(id, -32602, "tools/call requires { device: <device id>, ...toolArgs }");
    }

    const result = await routeToolCall({
      registry,
      sub,
      deviceId: device,
      name: name as ToolName,
      args: toolArgs,
    });
    return ok(id, result);
  } catch (cause) {
    if (cause instanceof DeviceNotFoundError) {
      return err(id, -32004, cause.message);
    }
    if (cause instanceof DeviceAccessError) {
      return err(id, -32003, cause.message);
    }
    const message = cause instanceof Error ? cause.message : String(cause);

    return ok(id, {
      content: [{ type: "text", text: message }],
      isError: true,
    });
  }
}
