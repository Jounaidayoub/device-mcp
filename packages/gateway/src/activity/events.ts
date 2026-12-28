import type { JsonValue } from "@device-mcp/core";

export type ActivityOutcome =
  | "succeeded"
  | "tool_error"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "disconnected"
  | "unavailable";

interface OwnerEvent {
  readonly at: number;
  readonly ownerId: string;
}

interface ExecutionEvent extends OwnerEvent {
  readonly executionId: string;
  readonly oauthAppId?: string;
}

interface DeviceCallEvent extends OwnerEvent {
  readonly callId: string;
  readonly executionId?: string;
  readonly oauthAppId?: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: string;
  readonly toolName: string;
  readonly operation: "device" | "discovery";
}

interface DeviceLifecycleEvent extends OwnerEvent {
  readonly type:
    | "device.registered"
    | "device.revoked"
    | "device.connected"
    | "device.disconnected"
    | "device.catalog_changed";
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly platform?: string;
  readonly connectionId?: string;
  readonly toolCount?: number;
}

interface Completed {
  readonly durationMs: number;
  readonly outcome: ActivityOutcome;
  readonly output?: unknown;
  readonly detail?: unknown;
}

export type ActivityEvent =
  | (ExecutionEvent & {
      readonly type: "execution.started";
      readonly code?: string;
    })
  | (ExecutionEvent & Completed & { readonly type: "execution.ended" })
  | (DeviceCallEvent & {
      readonly type: "call.started";
      readonly arguments?: JsonValue;
    })
  | (DeviceCallEvent & Completed & { readonly type: "call.ended" })
  | DeviceLifecycleEvent
  | (OwnerEvent & {
      readonly type:
        | "oauth.consent_stored"
        | "oauth.consent_updated"
        | "oauth.consent_removed"
        | "oauth.client_registered"
        | "oauth.refresh_revoked";
      readonly oauthAppId: string;
    });

export interface CaptureFlags {
  readonly code: boolean;
  readonly arguments: boolean;
  readonly output: boolean;
  readonly errors: boolean;
}

export interface GatewayActivity {
  readonly capture: CaptureFlags;
  publish(event: ActivityEvent): void;
}

export interface OperationalActivity {
  readonly type: ActivityEvent["type"] | "activity.history_write_failed";
  readonly outcome?: ActivityOutcome;
  readonly durationMs?: number;
}

export type OperationalConsumer = (
  event: OperationalActivity,
) => void | Promise<void>;
