import { Link } from "@tanstack/react-router"

import { devicePlatformLabel } from "@/components/device-platform"
import { ClientIdDisclosure } from "@/components/page-chrome"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { ActivityEntry, ActivityOutcome } from "@/lib/activity"
import { formatDetailedDateTime, formatDuration } from "@/lib/format"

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

function dateTime(at: number) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {formatDetailedDateTime(at)}
    </time>
  )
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
  const outcomeDetail =
    outcome === "tool_error" && isRun
      ? "Code Mode returned an error for this run."
      : outcome && (isCall || outcome === "failed")
        ? outcomes[outcome].detail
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
            <Badge variant="outline">No completion recorded</Badge>
          )}
        </div>
        <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {isCall && entry.operation === "discovery" && <span>Discovery</span>}
          <span>{dateTime(entry.startedAt ?? entry.at)}</span>
          {entry.durationMs !== undefined && (
            <span aria-label={`Duration ${formatDuration(entry.durationMs)}`}>
              · {formatDuration(entry.durationMs)}
            </span>
          )}
          <span className="text-muted-foreground">
            {deviceResult
              ? "Device returned an outcome"
              : "Gateway observation"}
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1.5 text-sm text-muted-foreground">
        {deviceId && (
          <p className="wrap-anywhere">
            Device{" "}
            <Link
              to="/dashboard"
              search={{ view: "activity", deviceId }}
              aria-label={`Filter activity for ${entry.deviceName ?? deviceId}`}
              className="text-link"
            >
              {entry.deviceName ?? deviceId}
            </Link>
            {entry.platform && <> · {devicePlatformLabel(entry.platform)}</>}
          </p>
        )}
        {isCall && (
          <p className="wrap-anywhere">
            {executionId ? (
              <Link
                to="/dashboard"
                search={{ view: "activity", runId: executionId }}
                className="text-link"
              >
                Open parent run
              </Link>
            ) : (
              "Standalone call"
            )}
          </p>
        )}
        {isRun && executionId && (
          <p>
            <Link
              to="/dashboard"
              search={{ view: "activity", runId: executionId }}
              className="text-link"
            >
              Open run
            </Link>
            {!!relatedCallCount && (
              <>
                {" "}
                · {relatedCallCount} {relatedCallCount === 1 ? "call" : "calls"}{" "}
                loaded
              </>
            )}
            {!!failedCallCount && <> · {failedCallCount} unsuccessful</>}
          </p>
        )}
        {entry.endedAt !== undefined && entry.startedAt === undefined && (
          <p>Start time unavailable in loaded history.</p>
        )}
        {outcomeDetail && <p>{outcomeDetail}</p>}
        {entry.timeoutLimitMs !== undefined && (
          <p>Timeout limit: {formatDuration(entry.timeoutLimitMs)}.</p>
        )}
        {entry.toolCount !== undefined && (
          <p>{entry.toolCount} tools reported</p>
        )}
        {oauthAppId && <ClientIdDisclosure clientId={oauthAppId} />}
      </CardContent>
    </Card>
  )
}
