import type { JsonValue } from "@device-mcp/core";
import { z } from "zod";

export const hostActivityLevelSchema = z.enum(["off", "error", "info", "debug"]);
export type HostActivityLevel = z.infer<typeof hostActivityLevelSchema>;

export type CallOperation = "device" | "discovery";

export type CallOutcome =
  | "succeeded"
  | "tool_error"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "not_found";

export type GatewayOutcome = "auth_rejected" | "replaced" | "rejected" | "network";

export type McpOutcome = "start_failed" | "closed" | "refresh_failed" | "transport_error";

export type ConfigReloadOutcome = "invalid_config" | "reload_failed";

export const gatewayDisconnectReason = new DOMException("Gateway connection ended", "AbortError");

export interface CaptureFlags {
  readonly arguments: boolean;
  readonly output: boolean;
  readonly errors: boolean;
}

interface Timestamped {
  readonly at?: number;
}

interface CallEvent extends Timestamped {
  readonly callId: string;
  readonly toolName: string;
  readonly operation: CallOperation;
}

interface Completed {
  readonly durationMs: number;
  readonly outcome: CallOutcome;
}

export type PublishActivityEvent =
  | (CallEvent & {
      readonly type: "call.started";
      readonly arguments?: JsonValue;
    })
  | (CallEvent &
      Completed & {
        readonly type: "call.ended";
        readonly output?: unknown;
        readonly detail?: unknown;
      })
  | (Timestamped & { readonly type: "host.started" | "host.stopped" })
  | (Timestamped & { readonly type: "host.config_reloaded" })
  | (Timestamped & {
      readonly type: "host.config_reload_failed";
      readonly outcome: ConfigReloadOutcome;
      readonly detail?: unknown;
    })
  | (Timestamped & {
      readonly type: "gateway.connecting";
      readonly attempt: number;
    })
  | (Timestamped & { readonly type: "gateway.connected" })
  | (Timestamped & { readonly type: "gateway.disconnected" })
  | (Timestamped & {
      readonly type: "gateway.fatal";
      readonly outcome: GatewayOutcome;
    })
  | (Timestamped & {
      readonly type: "mcp.started";
      readonly serverName: string;
      readonly toolCount: number;
    })
  | (Timestamped & {
      readonly type: "mcp.stopped";
      readonly serverName: string;
    })
  | (Timestamped & {
      readonly type: "mcp.failed";
      readonly serverName: string;
      readonly outcome: McpOutcome;
    })
  | (Timestamped & {
      readonly type: "mcp.catalog_changed";
      readonly toolCount: number;
    });

export type HostActivityEvent = PublishActivityEvent & { readonly at: number };

export type OperationalActivityType = HostActivityEvent["type"];

export interface OperationalActivity {
  readonly type: OperationalActivityType;
  readonly at: number;
  readonly outcome?:
    | CallOutcome
    | GatewayOutcome
    | McpOutcome
    | ConfigReloadOutcome;
  readonly durationMs?: number;
  readonly attempt?: number;
  readonly activeCalls?: number;
  readonly toolCount?: number;
}

export type OperationalConsumer = (
  event: OperationalActivity,
) => void | Promise<void>;

export type HistoryConsumer = (event: HostActivityEvent) => void | Promise<void>;

export interface HostActivity {
  readonly capture: CaptureFlags;
  publish(event: PublishActivityEvent): void;
}
