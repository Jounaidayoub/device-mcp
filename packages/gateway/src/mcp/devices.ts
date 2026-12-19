import type {
  DeviceInfo,
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import { listActiveDevices } from "../devices";
import { readGatewayConfig, type Env } from "../env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
  callTool(
    input: {
      id: string;
      name: string;
      arguments: JsonObject;
    },
    timeoutMs?: number,
  ): Promise<ToolCallResult>;
  cancelCall(id: string): Promise<void>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

export class DeviceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceUnavailableError";
  }
}

export interface Device {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly online: boolean;
  readonly tools: readonly ToolDefinition[];
  call(
    name: string,
    args: JsonObject,
    signal: AbortSignal,
  ): Promise<ToolCallResult>;
}

export interface UserDevices {
  list(): Device[];
  resolve(identifier: string): Device;
}

export interface LoadUserDevicesOptions {
  callTimeoutMs?: number;
}

export function resolveDevice(
  devices: readonly Device[],
  identifier: string,
): Device {
  const byId = devices.find((device) => device.id === identifier);
  if (byId) return byId;
  const byName = devices.filter((device) => device.name === identifier);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    const online = byName.filter((device) => device.online);
    if (online.length === 1) return online[0]!;
  }
  throw new DeviceUnavailableError(
    byName.length > 1
      ? "Device name is ambiguous. Use the id from devices()."
      : "Device not found. Call devices() and use a device id.",
  );
}

export async function loadUserDevices(
  env: Env,
  userId: string,
  options: LoadUserDevicesOptions = {},
): Promise<UserDevices> {
  const rows = userId ? await listActiveDevices(env, userId) : [];
  const channels = env.DEVICE_CHANNEL as unknown as ChannelNamespace;
  const callTimeoutMs =
    options.callTimeoutMs ?? readGatewayConfig(env).deviceCallTimeoutMs;
  const devices: Device[] = await Promise.all(
    rows.map(async (row) => {
      const stub = channels.getByName(row.id);
      const info = await stub.describe().catch(() => null);
      const id = row.id;
      const name = info?.name ?? row.name;
      const platform = info?.platform ?? row.platform;
      const online = info !== null;
      const tools = info?.tools ?? [];
      return {
        id,
        name,
        platform,
        online,
        tools,
        async call(toolName, args, signal) {
          if (!info) {
            throw new DeviceUnavailableError(`Device ${name} is offline.`);
          }
          if (!tools.some((tool) => tool.name === toolName)) {
            throw new DeviceUnavailableError(
              `Device ${name} does not provide ${toolName}.`,
            );
          }
          if (signal.aborted) {
            throw new DeviceUnavailableError("Tool call aborted.");
          }
          const callId = crypto.randomUUID();
          let onAbort: (() => void) | undefined;
          const aborted = new Promise<never>((_, reject) => {
            onAbort = () => {
              void stub.cancelCall(callId).catch(() => {});
              reject(new DeviceUnavailableError("Tool call aborted."));
            };
            signal.addEventListener("abort", onAbort, { once: true });
          });
          try {
            return await Promise.race([
              stub.callTool(
                {
                  id: callId,
                  name: toolName,
                  arguments: args,
                },
                callTimeoutMs,
              ),
              aborted,
            ]);
          } finally {
            if (onAbort) signal.removeEventListener("abort", onAbort);
          }
        },
      };
    }),
  );

  return {
    list: () => devices,
    resolve: (identifier: string) => resolveDevice(devices, identifier),
  };
}
