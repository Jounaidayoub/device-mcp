import type { ToolCallResult } from "./call.js";
import { textResult } from "./call.js";

export type CoreErrorKind =
  | "device_unavailable"
  | "device_offline"
  | "identity_mismatch"
  | "invalid_wire"
  | "tool_execution"
  | "auth_failed";

export class DeviceUnavailableError extends Error {
  readonly kind = "device_unavailable" as const;
  constructor(readonly deviceId: string) {
    super(`Device unavailable: ${deviceId}`);
    this.name = "DeviceUnavailableError";
  }
}

export class DeviceOfflineError extends Error {
  readonly kind = "device_offline" as const;
  constructor(readonly deviceId: string) {
    super(`Device offline: ${deviceId}`);
    this.name = "DeviceOfflineError";
  }
}

export class IdentityMismatchError extends Error {
  readonly kind = "identity_mismatch" as const;
  constructor(
    readonly expectedDeviceId: string,
    readonly actualDeviceId: string,
  ) {
    super(
      `Device identity mismatch: expected ${expectedDeviceId}, got ${actualDeviceId}`,
    );
    this.name = "IdentityMismatchError";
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

export type CoreError =
  | DeviceUnavailableError
  | DeviceOfflineError
  | IdentityMismatchError
  | InvalidWireError
  | ToolExecutionError
  | AuthFailedError;

export function isCoreError(value: unknown): value is CoreError {
  return (
    value instanceof DeviceUnavailableError ||
    value instanceof DeviceOfflineError ||
    value instanceof IdentityMismatchError ||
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
