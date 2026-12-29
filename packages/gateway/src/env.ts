import { z } from "zod";
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_TOOL_CALLS,
  DEFAULT_TIMEOUT_MS,
  type CodeModeOptions,
} from "@device-mcp/codemode";
import type { DeviceChannel } from "./deviceChannel";

export const DEFAULT_TOKEN_BUDGET = 2_000;
export const DEFAULT_DEVICE_CALL_TIMEOUT_MS = 120_000;
export const DEFAULT_SOCKET_STALE_THRESHOLD_MS = 75_000;
export const DEFAULT_ONLINE_PROBE_TIMEOUT_MS = 1_500;
const blankText = z.literal("").transform(() => undefined);
const positiveIntTextSchema = z.string().trim().pipe(z.union([
  blankText,
  z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()),
])).optional();
const booleanTextSchema = z.string().trim().pipe(z.union([
  blankText,
  z.stringbool({ truthy: ["true", "1"], falsy: ["false", "0"] }),
])).optional();

export interface Env {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  PUBLIC_GATEWAY_URL?: string;
  CODEMODE_TIMEOUT_MS?: string;
  CODEMODE_MAX_TOOL_CALLS?: string;
  CODEMODE_MAX_OUTPUT_BYTES?: string;
  CODEMODE_TOKEN_BUDGET?: string;
  GATEWAY_DEVICE_CALL_TIMEOUT_MS?: string;
  GATEWAY_SOCKET_STALE_THRESHOLD_MS?: string;
  GATEWAY_ONLINE_PROBE_TIMEOUT_MS?: string;
  GATEWAY_CATALOG_NOTICES?: string;
  GATEWAY_ACTIVITY_HISTORY?: string | boolean;
  GATEWAY_ACTIVITY_LOG_LEVEL?: string;
  GATEWAY_ACTIVITY_CAPTURE_CODE?: string | boolean;
  GATEWAY_ACTIVITY_CAPTURE_ARGUMENTS?: string | boolean;
  GATEWAY_ACTIVITY_CAPTURE_OUTPUT?: string | boolean;
  GATEWAY_ACTIVITY_CAPTURE_ERRORS?: string | boolean;
  DEVICE_CHANNEL: DurableObjectNamespace<DeviceChannel>;
  ASSETS: Fetcher;
}

export class GatewayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayConfigError";
  }
}

export interface GatewayConfig {
  readonly codemode: Required<
    Pick<
      CodeModeOptions,
      "timeoutMs" | "maxToolCalls" | "maxOutputBytes" | "tokenBudget"
    >
  >;
  readonly deviceCallTimeoutMs: number;
  readonly socketStaleThresholdMs: number;
  readonly onlineProbeTimeoutMs: number;
  readonly catalogNotices: boolean;
}

export function parsePositiveIntEnv(
  name: string,
  value: unknown,
  fallback: number,
): number {
  const parsed = positiveIntTextSchema.safeParse(value);
  if (!parsed.success) {
    throw new GatewayConfigError(`${name} must be a positive integer`);
  }
  return parsed.data ?? fallback;
}

export function parseBooleanEnv(
  name: string,
  value: unknown,
  fallback: boolean,
): boolean {
  const parsed = booleanTextSchema.safeParse(value);
  if (!parsed.success) throw new GatewayConfigError(`${name} must be a boolean`);
  return parsed.data ?? fallback;
}

export function readGatewayConfig(env: Env): GatewayConfig {
  const timeoutMs = parsePositiveIntEnv(
    "CODEMODE_TIMEOUT_MS",
    env.CODEMODE_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
  );
  const maxToolCalls = parsePositiveIntEnv(
    "CODEMODE_MAX_TOOL_CALLS",
    env.CODEMODE_MAX_TOOL_CALLS,
    DEFAULT_MAX_TOOL_CALLS,
  );
  const maxOutputBytes = parsePositiveIntEnv(
    "CODEMODE_MAX_OUTPUT_BYTES",
    env.CODEMODE_MAX_OUTPUT_BYTES,
    DEFAULT_MAX_OUTPUT_BYTES,
  );
  const tokenBudget = parsePositiveIntEnv(
    "CODEMODE_TOKEN_BUDGET",
    env.CODEMODE_TOKEN_BUDGET,
    DEFAULT_TOKEN_BUDGET,
  );
  const configuredDeviceCallTimeoutMs = parsePositiveIntEnv(
    "GATEWAY_DEVICE_CALL_TIMEOUT_MS",
    env.GATEWAY_DEVICE_CALL_TIMEOUT_MS,
    DEFAULT_DEVICE_CALL_TIMEOUT_MS,
  );
  const socketStaleThresholdMs = parsePositiveIntEnv(
    "GATEWAY_SOCKET_STALE_THRESHOLD_MS",
    env.GATEWAY_SOCKET_STALE_THRESHOLD_MS,
    DEFAULT_SOCKET_STALE_THRESHOLD_MS,
  );
  const onlineProbeTimeoutMs = parsePositiveIntEnv(
    "GATEWAY_ONLINE_PROBE_TIMEOUT_MS",
    env.GATEWAY_ONLINE_PROBE_TIMEOUT_MS,
    DEFAULT_ONLINE_PROBE_TIMEOUT_MS,
  );
  const catalogNotices = parseBooleanEnv(
    "GATEWAY_CATALOG_NOTICES",
    env.GATEWAY_CATALOG_NOTICES,
    true,
  );
  return Object.freeze({
    codemode: Object.freeze({
      timeoutMs,
      maxToolCalls,
      maxOutputBytes,
      tokenBudget,
    }),
    deviceCallTimeoutMs: Math.max(configuredDeviceCallTimeoutMs, timeoutMs),
    socketStaleThresholdMs,
    onlineProbeTimeoutMs,
    catalogNotices,
  });
}
