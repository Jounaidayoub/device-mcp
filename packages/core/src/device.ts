import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  parseToolCallInput,
  toolNameSchema,
  type ToolCallInput,
  type ToolCallResult,
  type ToolName,
} from "./call.js";

export const deviceInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  tools: z.array(toolNameSchema),
  ownerId: z.string().min(1),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

export function parseDeviceInfo(value: unknown): DeviceInfo {
  return deviceInfoSchema.parse(value);
}

export const deviceListItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  online: z.boolean(),
});
export type DeviceListItem = z.infer<typeof deviceListItemSchema>;

export interface DeviceConnection {
  describe(): Promise<DeviceInfo>;
  call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
  cancel?(id: string): void;
}

export interface DeviceRecord {
  info: DeviceInfo;
  connection: DeviceConnection;
}

export class DeviceNotFoundError extends Error {
  readonly code = "device_not_found";
  constructor(readonly deviceId: string) {
    super(`Device not found: ${deviceId}`);
    this.name = "DeviceNotFoundError";
  }
}

export class DeviceAccessError extends Error {
  readonly code = "device_access_denied";
  constructor(
    readonly deviceId: string,
    readonly sub: string,
  ) {
    super(`Device ${deviceId} is not owned by ${sub}`);
    this.name = "DeviceAccessError";
  }
}

export function isDeviceOwnedBy(info: DeviceInfo, sub: string): boolean {
  return info.ownerId === sub;
}

export function filterDevicesForOwner(
  devices: readonly DeviceRecord[],
  sub: string,
): DeviceRecord[] {
  return devices.filter((d) => isDeviceOwnedBy(d.info, sub));
}

export function assertDeviceOwned(info: DeviceInfo, sub: string): void {
  if (!isDeviceOwnedBy(info, sub)) {
    throw new DeviceAccessError(info.id, sub);
  }
}

export class DeviceRegistry {
  private readonly byId = new Map<string, DeviceRecord>();

  register(record: DeviceRecord): void {
    this.byId.set(record.info.id, record);
  }

  unregister(id: string): boolean {
    return this.byId.delete(id);
  }

  get(id: string): DeviceRecord | undefined {
    return this.byId.get(id);
  }

  require(id: string): DeviceRecord {
    const found = this.byId.get(id);
    if (!found) throw new DeviceNotFoundError(id);
    return found;
  }

  list(): DeviceRecord[] {
    return [...this.byId.values()];
  }

  listForOwner(sub: string): DeviceRecord[] {
    return filterDevicesForOwner(this.list(), sub);
  }

  get size(): number {
    return this.byId.size;
  }
}

export async function listDevices(
  registry: DeviceRegistry,
  sub: string,
): Promise<DeviceListItem[]> {
  const owned = registry.listForOwner(sub);
  return Promise.all(
    owned.map(async (record): Promise<DeviceListItem> => {
      let online = false;
      try {
        await record.connection.describe();
        online = true;
      } catch {
        online = false;
      }
      return {
        id: record.info.id,
        name: record.info.name,
        platform: record.info.platform,
        online,
      };
    }),
  );
}

export async function routeToolCall(options: {
  registry: DeviceRegistry;
  sub: string;
  deviceId: string;
  name: ToolName;
  args: unknown;
  signal?: AbortSignal;
  id?: string;
}): Promise<ToolCallResult> {
  const record = options.registry.require(options.deviceId);
  assertDeviceOwned(record.info, options.sub);
  if (
    typeof options.args !== "object" ||
    options.args === null ||
    Array.isArray(options.args)
  ) {
    throw new Error("Tool arguments must be an object");
  }
  const input: ToolCallInput = parseToolCallInput({
    id: options.id ?? randomUUID(),
    name: options.name,
    arguments: options.args,
  });
  return record.connection.call(input, options.signal);
}
