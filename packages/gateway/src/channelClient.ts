import type { DeviceInfo } from "@device-mcp/core";
import type { DeviceChannel } from "./deviceChannel";
import { readGatewayConfig, type Env } from "./env";

export type DeviceChannelStub = Pick<
  DeviceChannel,
  "describe" | "snapshot" | "clearNotice" | "callToolOutcome" | "cancelCall"
>;

export interface DeviceSnapshot {
  readonly info: DeviceInfo;
  readonly notice: string | null;
}

export function getDeviceChannelStub(env: Env, id: string): DeviceChannelStub {
  const channels = env.DEVICE_CHANNEL as unknown as {
    getByName(name: string): DeviceChannelStub;
  };
  return channels.getByName(id);
}

async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([operation.catch(() => null), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function probeDevice(
  env: Env,
  id: string,
  timeoutMs = readGatewayConfig(env).onlineProbeTimeoutMs,
): Promise<DeviceInfo | null> {
  return withTimeout(getDeviceChannelStub(env, id).describe(), timeoutMs);
}

export function snapshotDevice(
  env: Env,
  id: string,
  timeoutMs = readGatewayConfig(env).onlineProbeTimeoutMs,
): Promise<DeviceSnapshot | null> {
  return withTimeout(getDeviceChannelStub(env, id).snapshot(), timeoutMs);
}
