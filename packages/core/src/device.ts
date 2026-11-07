import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  parseToolCallInput,
  toolNameSchema,
  type ToolCallInput,
  type ToolCallResult,
  type ToolName,
} from "./call.js";
import {
  AuthFailedError,
  DeviceUnavailableError,
  InvalidWireError,
  isCoreError,
  toCoreError,
} from "./errors.js";
import { isJsonObject } from "./tool.js";

export const deviceInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  tools: z.array(toolNameSchema),
  ownerId: z.string().min(1),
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

export interface DeviceConnection {
  describe(): Promise<DeviceInfo>;
  call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
  cancel?(id: string): void;
}

export interface DeviceRecord {
  info: DeviceInfo;
  connection: DeviceConnection;
}

export class DeviceNotFoundError extends DeviceUnavailableError {
  constructor(deviceId: string) {
    super(deviceId);
    this.name = "DeviceNotFoundError";
  }
}

export class DeviceAccessError extends AuthFailedError {
  constructor(deviceId: string, sub: string) {
    super(deviceId, sub);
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
  if (!isJsonObject(options.args)) {
    throw new InvalidWireError("Tool arguments must be a JSON object");
  }
  const id = options.id ?? randomUUID();
  let input: ToolCallInput;
  try {
    input = parseToolCallInput({
      id,
      name: options.name,
      arguments: options.args,
    });
  } catch (cause) {
    if (isCoreError(cause)) throw cause;
    throw new InvalidWireError("ToolCallInput wire validation failed", cause);
  }
  try {
    return await record.connection.call(input, options.signal);
  } catch (cause) {
    throw toCoreError(cause, { toolCallId: id, toolName: options.name });
  }
}
