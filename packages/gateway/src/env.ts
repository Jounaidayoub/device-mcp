import type { DeviceChannel } from "./deviceChannel";

export interface Env {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  PUBLIC_GATEWAY_URL?: string;
  DEVICE_CHANNEL: DurableObjectNamespace<DeviceChannel>;
  ASSETS: Fetcher;
}
