import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { ActivityEntry, ActivityOutcome } from "@/lib/activity"

export const outcomes: Record<
  ActivityOutcome,
  { label: string; detail?: string }
> = {
  succeeded: { label: "Succeeded" },
  tool_error: {
    label: "Tool error",
    detail: "The device returned an error for this tool call.",
  },
  failed: {
    label: "Failed",
    detail: "The gateway could not complete this operation.",
  },
  timed_out: {
    label: "Timed out",
    detail:
      "The gateway stopped waiting. The device may have continued running the tool.",
  },
  cancelled: {
    label: "Cancelled",
    detail:
      "The gateway cancelled its wait. This does not confirm that the device stopped.",
  },
  disconnected: {
    label: "Disconnected",
    detail: "The connection closed before the gateway received a result.",
  },
  unavailable: {
    label: "Unavailable",
    detail: "The gateway could not reach the requested device or tool.",
  },
}

const eventTitles: Partial<
  Record<NonNullable<ActivityEntry["eventType"]>, string>
> = {
  "device.registered": "Device paired",
  "device.revoked": "Device revoked",
  "device.connected": "Device connected",
  "device.disconnected": "Device disconnected",
  "device.catalog_changed": "Device tools updated",
  "oauth.consent_stored": "Application authorized",
  "oauth.consent_updated": "Application authorization updated",
  "oauth.consent_removed": "Application authorization removed",
  "oauth.client_registered": "Application registered",
  "oauth.refresh_revoked": "Application refresh token revoked",
}

const links = "underline underline-offset-4 hover:text-foreground"
const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
})

function dateTime(at: number) {
  return (
    <time dateTime={new Date(at).toISOString()}>{dateFormat.format(at)}</time>
  )
}

function formatDuration(milliseconds: number) {
  if (milliseconds < 1000) return `${milliseconds} ms`
  return `${(milliseconds / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} s`
}

export function ActivityEntryCard({
  entry,
  relatedCallCount,
  failedCallCount,
}: {
  entry: ActivityEntry
  relatedCallCount?: number
  failedCallCount?: number
}) {
  const { kind, outcome, deviceId, executionId, oauthAppId, eventType } = entry
  const isCall = kind === "call"
  const isRun = kind === "run"
  const deviceResult =
    isCall && (outcome === "succeeded" || outcome === "tool_error")
  const title = isCall
    ? (entry.toolName ?? "Tool call")
    : isRun
      ? "Code Mode run"
      : ((eventType && eventTitles[eventType]) ?? "Activity event")
  const label = isCall
    ? entry.operation === "discovery"
      ? "Discovery call"
      : "Tool call"
    : isRun
      ? "Run"
      : kind === "device"
        ? "Device event"
        : "OAuth event"
  const outcomeDetail =
    outcome === "tool_error" && isRun
      ? "Code Mode returned an error for this run."
      : outcome && (isCall || outcome === "failed")
        ? outcomes[outcome].detail
        : null
  const runHref = executionId
    ? `/dashboard?${new URLSearchParams({ view: "activity", runId: executionId })}`
    : null

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="min-w-0">
            <h2 className="wrap-anywhere">{title}</h2>
          </CardTitle>
          {outcome && (
            <Badge
              variant={outcome === "succeeded" ? "success" : "destructive"}
            >
              {outcomes[outcome].label}
            </Badge>
          )}
          {!outcome && (isCall || isRun) && (
            <Badge variant="secondary">No completion recorded</Badge>
          )}
        </div>
        <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs">
          <span>{label} ·</span>
          {dateTime(entry.startedAt ?? entry.at)}
          {entry.durationMs !== undefined && (
            <span>· {formatDuration(entry.durationMs)}</span>
          )}
          <span>
            · {deviceResult ? "Device result" : "Gateway observation"}
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1.5 text-sm text-muted-foreground">
        {deviceId && (
          <p className="wrap-anywhere">
            Device:{" "}
            <a
              href={`/dashboard?${new URLSearchParams({ view: "activity", deviceId })}`}
              aria-label={`Filter activity for ${entry.deviceName ?? deviceId}`}
              className={links}
            >
              {entry.deviceName ?? deviceId}
            </a>
            {entry.platform && <> · {entry.platform}</>}
          </p>
        )}
        {oauthAppId && (
          <p className="wrap-anywhere">
            OAuth application ID: <code className="text-xs">{oauthAppId}</code>
          </p>
        )}
        {isCall && (
          <p className="wrap-anywhere">
            {runHref ? (
              <a href={runHref} className={links}>
                View parent run and related calls
              </a>
            ) : (
              "Standalone call"
            )}
          </p>
        )}
        {isRun && runHref && (
          <p>
            <a href={runHref} className={links}>
              View run and calls
            </a>
            {relatedCallCount !== undefined && (
              <>
                {" "}
                · {relatedCallCount} recorded{" "}
                {relatedCallCount === 1 ? "call" : "calls"} loaded
              </>
            )}
            {!!failedCallCount && <> · {failedCallCount} unsuccessful</>}
          </p>
        )}
        {entry.endedAt !== undefined && entry.startedAt === undefined && (
          <p>Start record not loaded or unavailable.</p>
        )}
        {outcomeDetail && <p>{outcomeDetail}</p>}
        {entry.timeoutLimitMs !== undefined && (
          <p>Timeout limit: {formatDuration(entry.timeoutLimitMs)}.</p>
        )}
        {entry.toolCount !== undefined && (
          <p>{entry.toolCount} tools reported</p>
        )}
      </CardContent>
    </Card>
  )
}
