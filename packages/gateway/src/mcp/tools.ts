import { z } from "zod";
import { isCoreError } from "@device-mcp/core";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import type { UserDevices } from "./devices";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  handler(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

const deviceProperty = {
  type: "string",
  minLength: 1,
  description:
    "The id returned by list_devices for the target device. A unique exact display name is also accepted, but the id is preferred.",
};

function withDevice(schema: Record<string, unknown>) {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const required = Array.isArray(schema.required)
    ? (schema.required as string[])
    : [];
  return {
    ...schema,
    type: "object",
    properties: { ...properties, device: deviceProperty },
    required: [...new Set([...required, "device"])],
  };
}

function failure(error: unknown): ToolCallResult {
  const message =
    isCoreError(error) || error instanceof Error
      ? error.message
      : String(error);
  return { content: [{ type: "text", text: message }], isError: true };
}

export function buildTools(devices: UserDevices): ToolSpec[] {
  const listDevices: ToolSpec = {
    name: "list_devices",
    description:
      "List devices this account can access. Each result includes an id, a display name, the platform, and online status. To use read, bash, edit, or write, choose an online device and pass its id as the device argument.",
    inputSchema: z.object({ device: z.string().optional() }),
    async handler(args) {
      const filter = typeof args.device === "string" ? args.device : undefined;
      const items = devices
        .summaries()
        .filter((item) => !filter || item.id === filter);
      return { content: [{ type: "text", text: JSON.stringify(items) }] };
    },
  };

  const deviceTools = devices.toolDefinitions().map(
    (tool): ToolSpec => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.fromJSONSchema(
        withDevice(tool.inputSchema as Record<string, unknown>) as Parameters<
          typeof z.fromJSONSchema
        >[0],
      ),
      async handler(args, signal) {
        const { device, ...rest } = args;
        try {
          return await devices.call(
            String(device),
            tool.name,
            rest as JsonObject,
            signal,
          );
        } catch (error) {
          return failure(error);
        }
      },
    }),
  );

  return [listDevices, ...deviceTools];
}
