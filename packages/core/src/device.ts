import { z } from "zod";
import { InvalidWireError } from "./errors.js";
import { toolDefinitionSchema, toolNameSchema } from "./tools.js";
import type { ToolCallInput, ToolCallResult } from "./call.js";

export const deviceMcpServerSchema = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  hasInstructions: z.boolean(),
  instructionsSummary: z.string().optional(),
  tools: z.array(toolNameSchema),
});
export type DeviceMcpServerInfo = z.infer<typeof deviceMcpServerSchema>;

export const deviceInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  tools: z.array(toolDefinitionSchema),
  mcpServers: z.array(deviceMcpServerSchema).optional(),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

export function parseDeviceInfo(value: unknown): DeviceInfo {
  const parsed = deviceInfoSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidWireError(`DeviceInfo: ${parsed.error.message}`, parsed.error);
  }
  return parsed.data;
}

export const deviceListItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  online: z.boolean(),
});
export type DeviceListItem = z.infer<typeof deviceListItemSchema>;

export function parseDeviceListItem(value: unknown): DeviceListItem {
  const parsed = deviceListItemSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidWireError(`DeviceListItem: ${parsed.error.message}`, parsed.error);
  }
  return parsed.data;
}

export interface DeviceConnection {
  describe(): Promise<DeviceInfo>;
  call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
}
