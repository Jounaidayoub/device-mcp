import { textResult } from "./call.js";
import type { ToolCallResult } from "./call.js";

export type CoreErrorKind =
  | "device_not_found"
  | "device_offline"
  | "invalid_wire"
  | "tool_execution"
  | "auth_failed";

export class DeviceNotFoundError extends Error {
  readonly kind = "device_not_found" as const;
  constructor(readonly deviceId: string) {
    super(`Device not found: ${deviceId}`);
    this.name = "DeviceNotFoundError";
  }
}

export class DeviceOfflineError extends Error {
  readonly kind = "device_offline" as const;
  constructor(readonly deviceId: string) {
    super(`Device offline: ${deviceId}`);
    this.name = "DeviceOfflineError";
  }
}

export class InvalidWireError extends Error {
  readonly kind = "invalid_wire" as const;
  constructor(
    readonly detail: string,
    readonly cause?: unknown,
  ) {
    super(`Invalid wire data: ${detail}`);
    this.name = "InvalidWireError";
  }
}

export class ToolExecutionError extends Error {
  readonly kind = "tool_execution" as const;
  constructor(
    readonly toolCallId: string,
    readonly toolName: string,
    readonly cause?: unknown,
  ) {
    super(
      `Tool execution failed (${toolName}/${toolCallId}): ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "ToolExecutionError";
  }
}

export class AuthFailedError extends Error {
  readonly kind = "auth_failed" as const;
  constructor(
    readonly deviceId: string,
    readonly sub: string,
  ) {
    super(`Authentication/authorization failed for device ${deviceId} and subject ${sub}`);
    this.name = "AuthFailedError";
  }
}

export const DeviceNotFound = DeviceNotFoundError;
export type DeviceNotFound = DeviceNotFoundError;
export const DeviceOffline = DeviceOfflineError;
export type DeviceOffline = DeviceOfflineError;
export const InvalidWire = InvalidWireError;
export type InvalidWire = InvalidWireError;
export const ToolExecution = ToolExecutionError;
export type ToolExecution = ToolExecutionError;
export const AuthFailed = AuthFailedError;
export type AuthFailed = AuthFailedError;

export type CoreError =
  | DeviceNotFoundError
  | DeviceOfflineError
  | InvalidWireError
  | ToolExecutionError
  | AuthFailedError;

export function isCoreError(value: unknown): value is CoreError {
  return (
    value instanceof DeviceNotFoundError ||
    value instanceof DeviceOfflineError ||
    value instanceof InvalidWireError ||
    value instanceof ToolExecutionError ||
    value instanceof AuthFailedError
  );
}

export function toCoreError(
  value: unknown,
  context: { toolCallId: string; toolName: string },
): CoreError {
  if (isCoreError(value)) return value;
  return new ToolExecutionError(context.toolCallId, context.toolName, value);
}

export function coreErrorToResult(error: CoreError): ToolCallResult {
  return textResult(error.message, { isError: true });
}
