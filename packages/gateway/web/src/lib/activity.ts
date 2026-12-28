export type ActivityOutcome =
  | "succeeded"
  | "tool_error"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "disconnected"
  | "unavailable"

type Event = {
  id: string
  at: number
  oauthAppId?: string
}

type RunEvent = Event & { executionId: string }
type CallEvent = Event & {
  callId: string
  executionId?: string
  deviceId: string
  deviceName: string
  platform: string
  toolName: string
  operation: "device" | "discovery"
}
type Completed = {
  durationMs: number
  outcome: ActivityOutcome
  detail?: unknown
}
type LifecycleEvent = Event & {
  type:
    | "device.registered"
    | "device.revoked"
    | "device.connected"
    | "device.disconnected"
    | "device.catalog_changed"
  deviceId: string
  deviceName?: string
  platform?: string
  toolCount?: number
}
type OAuthEvent = Event & {
  type:
    | "oauth.consent_stored"
    | "oauth.consent_updated"
    | "oauth.consent_removed"
    | "oauth.client_registered"
    | "oauth.refresh_revoked"
  oauthAppId: string
}

type ActivityEvent =
  | (RunEvent & { type: "execution.started" })
  | (RunEvent & Completed & { type: "execution.ended" })
  | (CallEvent & { type: "call.started" })
  | (CallEvent & Completed & { type: "call.ended" })
  | LifecycleEvent
  | OAuthEvent

export type ActivityResponse = {
  enabled: boolean
  events: ActivityEvent[]
  nextCursor: string | null
}

export type ActivityEntry = Event & {
  kind: "call" | "run" | "device" | "oauth"
  startedAt?: number
  endedAt?: number
  durationMs?: number
  outcome?: ActivityOutcome
  deviceId?: string
  deviceName?: string
  toolName?: string
  executionId?: string
  detail?: unknown
  operation?: CallEvent["operation"]
  eventType?: LifecycleEvent["type"] | OAuthEvent["type"]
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
              detail: event.detail,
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
    const [older, newer] = earlier.at > entry.at ? [entry, earlier] : [earlier, entry]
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
