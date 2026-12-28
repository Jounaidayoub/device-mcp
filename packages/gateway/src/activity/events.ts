import { jsonValueSchema } from "@device-mcp/core";
import { z } from "zod";

const outcome = z.enum([
  "succeeded", "tool_error", "failed", "timed_out", "cancelled", "disconnected", "unavailable",
]);
export type ActivityOutcome = z.infer<typeof outcome>;

const common = z.object({ at: z.int().nonnegative() });
const device = common.extend({
  deviceId: z.string(),
  deviceName: z.string().optional(),
  platform: z.string().optional(),
});
const execution = common.extend({
  executionId: z.string(),
  oauthAppId: z.string().optional(),
});
const call = device.extend({
  deviceName: z.string(),
  platform: z.string(),
  callId: z.string(),
  executionId: z.string().optional(),
  oauthAppId: z.string().optional(),
  toolName: z.string(),
  operation: z.enum(["device", "discovery"]),
});
const completion = {
  durationMs: z.number(),
  outcome,
  output: z.unknown().optional(),
  detail: z.unknown().optional(),
};

export const activityDataSchema = z.discriminatedUnion("type", [
  execution.extend({ type: z.literal("execution.started"), code: z.string().optional() }),
  execution.extend({ type: z.literal("execution.ended"), ...completion }),
  call.extend({ type: z.literal("call.started"), arguments: jsonValueSchema.optional() }),
  call.extend({ type: z.literal("call.ended"), ...completion }),
  device.extend({
    type: z.enum(["device.registered", "device.revoked", "device.connected", "device.disconnected", "device.catalog_changed"]),
    connectionId: z.string().optional(),
    toolCount: z.int().nonnegative().optional(),
  }),
  common.extend({
    type: z.enum(["oauth.consent_stored", "oauth.consent_updated", "oauth.consent_removed", "oauth.client_registered", "oauth.refresh_revoked"]),
    oauthAppId: z.string(),
  }),
]);
export type ActivityData = z.infer<typeof activityDataSchema>;
export type ActivityEvent = ActivityData & { readonly ownerId: string };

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
