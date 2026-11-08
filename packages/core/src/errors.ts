import { textResult } from "./call.js";
import type { ToolCallResult } from "./call.js";

export type CoreErrorKind =
  | "device_auth_rejected"
  | "device_identity_mismatch"
  | "device_offline"
  | "invalid_wire"
  | "tool_not_found"
  | "tool_execution";

export class DeviceAuthRejectedError extends Error {
  readonly kind = "device_auth_rejected" as const;
  constructor(readonly deviceId: string) {
    super(`Device rejected authentication: ${deviceId}`);
    this.name = "DeviceAuthRejectedError";
  }
}

export class DeviceIdentityMismatchError extends Error {
  readonly kind = "device_identity_mismatch" as const;
  constructor(
    readonly expectedDeviceId: string,
    readonly actualDeviceId: string,
  ) {
    super(
      `Device identity mismatch: expected ${expectedDeviceId}, got ${actualDeviceId}`,
    );
    this.name = "DeviceIdentityMismatchError";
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

export class ToolNotFoundError extends Error {
  readonly kind = "tool_not_found" as const;
  constructor(readonly toolName: string) {
    super(`Tool not found: ${toolName}`);
    this.name = "ToolNotFoundError";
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

export const DeviceAuthRejected = DeviceAuthRejectedError;
export type DeviceAuthRejected = DeviceAuthRejectedError;
export const DeviceIdentityMismatch = DeviceIdentityMismatchError;
export type DeviceIdentityMismatch = DeviceIdentityMismatchError;
export const DeviceOffline = DeviceOfflineError;
export type DeviceOffline = DeviceOfflineError;
export const InvalidWire = InvalidWireError;
export type InvalidWire = InvalidWireError;
export const ToolNotFound = ToolNotFoundError;
export type ToolNotFound = ToolNotFoundError;
export const ToolExecution = ToolExecutionError;
export type ToolExecution = ToolExecutionError;

export type CoreError =
  | DeviceAuthRejectedError
  | DeviceIdentityMismatchError
  | DeviceOfflineError
  | InvalidWireError
  | ToolNotFoundError
  | ToolExecutionError;

export function isCoreError(value: unknown): value is CoreError {
  return (
    value instanceof DeviceAuthRejectedError ||
    value instanceof DeviceIdentityMismatchError ||
    value instanceof DeviceOfflineError ||
    value instanceof InvalidWireError ||
    value instanceof ToolNotFoundError ||
    value instanceof ToolExecutionError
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
