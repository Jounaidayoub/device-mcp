import { z } from "zod"

import {
  activityOutcomeSchema,
  callEnded,
  callStarted,
  executionEnded,
  executionStarted,
  lifecycleEvent,
  oauthEvent,
} from "../../../src/activity/event-metadata"

export { activityOutcomeSchema as activityOutcome }
export type ActivityOutcome = z.infer<typeof activityOutcomeSchema>

const timeoutPattern = /\btool call timed out after (\d{1,9})ms\b/i

function parseTimeoutLimit(detail: unknown): number | undefined {
  if (typeof detail !== "string") return undefined
  const match = timeoutPattern.exec(detail)
  return match ? Number(match[1]) : undefined
}

const displayData = z.discriminatedUnion("type", [
  executionStarted.extend({ code: z.string().optional() }),
  executionEnded.extend({
    output: z.unknown().optional(),
    detail: z.unknown().optional(),
  }),
  callStarted.extend({ arguments: z.unknown().optional() }),
  callEnded.extend({
    output: z.unknown().optional(),
    detail: z.unknown().optional(),
  }),
  lifecycleEvent,
  oauthEvent,
])
type ActivityData = z.infer<typeof displayData>
type WireEvent = ActivityData & { id: string }
type Call = z.infer<typeof callStarted>

export type ActivityEntry = Pick<WireEvent, "id" | "at"> & {
  kind: "call" | "run" | "device" | "oauth"
  startedAt?: number
  endedAt?: number
  durationMs?: number
  outcome?: ActivityOutcome
  deviceId?: string
  deviceName?: string
  toolName?: string
  executionId?: string
  oauthAppId?: string
  timeoutLimitMs?: number
  operation?: Call["operation"]
  eventType?: ActivityData["type"]
  platform?: string
  toolCount?: number
  code?: string
  arguments?: unknown
  output?: unknown
  detail?: unknown
}

function projectEvent(event: WireEvent): ActivityEntry {
  const common = { id: event.id, at: event.at }
  switch (event.type) {
    case "execution.started":
    case "execution.ended":
      return {
        ...common,
        kind: "run",
        id: event.executionId,
        executionId: event.executionId,
        oauthAppId: event.oauthAppId,
        ...(event.type === "execution.started"
          ? { startedAt: event.at, code: event.code }
          : {
              endedAt: event.at,
              durationMs: event.durationMs,
              outcome: event.outcome,
              output: event.output,
              detail: event.detail,
            }),
      }
    case "call.started":
    case "call.ended":
      return {
        ...common,
        kind: "call",
        id: event.callId,
        executionId: event.executionId,
        oauthAppId: event.oauthAppId,
        deviceId: event.deviceId,
        deviceName: event.deviceName,
        toolName: event.toolName,
        platform: event.platform,
        operation: event.operation,
        ...(event.type === "call.started"
          ? { startedAt: event.at, arguments: event.arguments }
          : {
              endedAt: event.at,
              durationMs: event.durationMs,
              outcome: event.outcome,
              output: event.output,
              detail: event.detail,
              timeoutLimitMs:
                event.outcome === "timed_out"
                  ? parseTimeoutLimit(event.detail)
                  : undefined,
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
      return {
        ...common,
        kind: "oauth",
        eventType: event.type,
        oauthAppId: event.oauthAppId,
      }
  }
}

const historyEvent = z
  .intersection(displayData, z.object({ id: z.string().min(1) }))
  .refine(
    (event) =>
      event.at <= 8_640_000_000_000_000 &&
      (!("durationMs" in event) || event.durationMs >= 0)
  )
  .transform((event) => ({ id: event.id, entry: projectEvent(event) }))

export const activityResponse = z.object({
  enabled: z.boolean(),
  events: z.array(historyEvent),
  nextCursor: z.string().min(1).nullable(),
})

export type ActivityResponse = z.infer<typeof activityResponse>

export function activityEntries(
  events: ActivityResponse["events"]
): ActivityEntry[] {
  const grouped = new Map<string, ActivityEntry>()
  for (const { entry } of events) {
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
      code: newer.code ?? older.code,
      arguments:
        newer.arguments !== undefined ? newer.arguments : older.arguments,
      output: newer.output !== undefined ? newer.output : older.output,
      detail: newer.detail !== undefined ? newer.detail : older.detail,
    })
  }
  return [...grouped.values()].sort(
    (left, right) => right.at - left.at || right.id.localeCompare(left.id)
  )
}
