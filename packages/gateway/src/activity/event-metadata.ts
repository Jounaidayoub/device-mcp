import { z } from "zod";

export const activityOutcomeSchema = z.enum([
  "succeeded",
  "tool_error",
  "failed",
  "timed_out",
  "cancelled",
  "disconnected",
  "unavailable",
]);

const event = z.object({ at: z.int().nonnegative() });
const device = event.extend({
  deviceId: z.string(),
  deviceName: z.string().optional(),
  platform: z.string().optional(),
});
const execution = event.extend({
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
const completed = { durationMs: z.number(), outcome: activityOutcomeSchema };

export const executionStarted = execution.extend({ type: z.literal("execution.started") });
export const executionEnded = execution.extend({ type: z.literal("execution.ended"), ...completed });
export const callStarted = call.extend({ type: z.literal("call.started") });
export const callEnded = call.extend({ type: z.literal("call.ended"), ...completed });
export const lifecycleEvent = device.extend({
  type: z.enum([
    "device.registered",
    "device.revoked",
    "device.connected",
    "device.disconnected",
    "device.catalog_changed",
  ]),
  toolCount: z.int().nonnegative().optional(),
});
export const oauthEvent = event.extend({
  type: z.enum([
    "oauth.consent_stored",
    "oauth.consent_updated",
    "oauth.consent_removed",
    "oauth.client_registered",
    "oauth.refresh_revoked",
  ]),
  oauthAppId: z.string(),
});
