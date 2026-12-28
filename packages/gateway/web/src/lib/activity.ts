import { z } from "zod"

export const activityOutcome = z.enum([
  "succeeded",
  "tool_error",
  "failed",
  "timed_out",
  "cancelled",
  "disconnected",
  "unavailable",
])

const event = z.object({
  id: z.string().min(1),
  at: z.int().min(0).max(8_640_000_000_000_000),
  oauthAppId: z.string().min(1).optional(),
})

const run = event.extend({ executionId: z.string().min(1) })
const call = event.extend({
  callId: z.string().min(1),
  executionId: z.string().min(1).optional(),
  deviceId: z.string().min(1),
  deviceName: z.string(),
  platform: z.string(),
  toolName: z.string(),
  operation: z.enum(["device", "discovery"]),
})
const timeoutPattern = /\btool call timed out after (\d{1,9})ms\b/i
const completed = {
  durationMs: z.int().min(0),
  outcome: activityOutcome,
}
const lifecycle = event.extend({
  type: z.enum([
    "device.registered",
    "device.revoked",
    "device.connected",
    "device.disconnected",
    "device.catalog_changed",
  ]),
  deviceId: z.string().min(1),
  deviceName: z.string().optional(),
  platform: z.string().optional(),
  toolCount: z.int().min(0).optional(),
})
const oauth = event.extend({
  type: z.enum([
    "oauth.consent_stored",
    "oauth.consent_updated",
    "oauth.consent_removed",
    "oauth.client_registered",
    "oauth.refresh_revoked",
  ]),
  oauthAppId: z.string().min(1),
})

const activityEvent = z.discriminatedUnion("type", [
  run.extend({ type: z.literal("execution.started") }),
  run.extend({ type: z.literal("execution.ended"), ...completed }),
  call.extend({ type: z.literal("call.started") }),
  call.extend({
    type: z.literal("call.ended"),
    ...completed,
    detail: z
      .string()
      .regex(timeoutPattern)
      .transform((text) => Number(timeoutPattern.exec(text)?.[1]))
      .optional()
      .catch(undefined),
  }),
  lifecycle,
  oauth,
])

export const activityResponse = z.object({
  enabled: z.boolean(),
  events: z.array(activityEvent),
  nextCursor: z.string().min(1).nullable(),
})

export type ActivityOutcome = z.infer<typeof activityOutcome>
type ActivityEvent = z.infer<typeof activityEvent>
export type ActivityResponse = z.infer<typeof activityResponse>

export type ActivityEntry = z.infer<typeof event> & {
  kind: "call" | "run" | "device" | "oauth"
  startedAt?: number
  endedAt?: number
  durationMs?: number
  outcome?: ActivityOutcome
  deviceId?: string
  deviceName?: string
  toolName?: string
  executionId?: string
  timeoutLimitMs?: number
  operation?: z.infer<typeof call>["operation"]
  eventType?: z.infer<typeof lifecycle>["type"] | z.infer<typeof oauth>["type"]
  platform?: string
  toolCount?: number
}

function projectEvent(event: ActivityEvent): ActivityEntry {
  const common = { id: event.id, at: event.at, oauthAppId: event.oauthAppId }
  switch (event.type) {
    case "execution.started":
    case "execution.ended":
      return {
        ...common,
        kind: "run",
        id: event.executionId,
        executionId: event.executionId,
        ...(event.type === "execution.started"
          ? { startedAt: event.at }
          : {
              endedAt: event.at,
              durationMs: event.durationMs,
              outcome: event.outcome,
            }),
      }
    case "call.started":
    case "call.ended":
      return {
        ...common,
        kind: "call",
        id: event.callId,
        executionId: event.executionId,
        deviceId: event.deviceId,
        deviceName: event.deviceName,
        toolName: event.toolName,
        platform: event.platform,
        operation: event.operation,
        ...(event.type === "call.started"
          ? { startedAt: event.at }
          : {
              endedAt: event.at,
              durationMs: event.durationMs,
              outcome: event.outcome,
              timeoutLimitMs:
                event.outcome === "timed_out" ? event.detail : undefined,
            }),
      }
    case "device.registered":
    case "device.revoked":
    case "device.connected":
    case "device.disconnected":
    case "device.catalog_changed":
      return {
        ...common,
        kind: "device",
        eventType: event.type,
        deviceId: event.deviceId,
        deviceName: event.deviceName,
        platform: event.platform,
        toolCount: event.toolCount,
      }
    default:
      return { ...common, kind: "oauth", eventType: event.type }
  }
}

export function activityEntries(events: ActivityEvent[]): ActivityEntry[] {
  const grouped = new Map<string, ActivityEntry>()
  for (const event of events) {
    const entry = projectEvent(event)
    const key = `${entry.kind}:${entry.id}`
    const earlier = grouped.get(key)
    if (!earlier) {
      grouped.set(key, entry)
      continue
    }
    const [older, newer] =
      earlier.at > entry.at ? [entry, earlier] : [earlier, entry]
    grouped.set(key, {
      ...older,
      ...newer,
      oauthAppId: newer.oauthAppId ?? older.oauthAppId,
      executionId: newer.executionId ?? older.executionId,
    })
  }
  return [...grouped.values()].sort(
    (left, right) => right.at - left.at || right.id.localeCompare(left.id)
  )
}
