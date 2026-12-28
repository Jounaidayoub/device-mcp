import type { Env } from "../env";
import type { CaptureFlags } from "./events";

export type ActivityLogLevel = "off" | "error" | "info" | "debug";

function normalizeFlag(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "boolean") return value ? "true" : "false";
  return "invalid";
}

export function activityHistoryEnabled(env: Env): boolean {
  const value = normalizeFlag(env.GATEWAY_ACTIVITY_HISTORY);
  return value === undefined || value === "" || value === "true" || value === "1";
}

function captureEnabled(value: unknown): boolean {
  const normalized = normalizeFlag(value);
  return normalized === "true" || normalized === "1";
}

export function readActivityConfig(env: Env): {
  history: boolean;
  logLevel: ActivityLogLevel;
  capture: CaptureFlags;
} {
  const rawLevel = env.GATEWAY_ACTIVITY_LOG_LEVEL;
  const level = typeof rawLevel === "string" ? rawLevel.trim().toLowerCase() : undefined;
  const history = activityHistoryEnabled(env);
  return {
    history,
    logLevel:
      level === "off" || level === "error" || level === "debug" ? level : "info",
    capture: {
      code: history && captureEnabled(env.GATEWAY_ACTIVITY_CAPTURE_CODE),
      arguments: history && captureEnabled(env.GATEWAY_ACTIVITY_CAPTURE_ARGUMENTS),
      output: history && captureEnabled(env.GATEWAY_ACTIVITY_CAPTURE_OUTPUT),
      errors: history && captureEnabled(env.GATEWAY_ACTIVITY_CAPTURE_ERRORS),
    },
  };
}
