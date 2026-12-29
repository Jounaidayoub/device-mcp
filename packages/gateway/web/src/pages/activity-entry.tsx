import { useState } from "react"
import { Link } from "@tanstack/react-router"
import {
  ChevronRight,
  Code2,
  FilePenLine,
  FilePlus2,
  FileText,
  Globe,
  KeyRound,
  Monitor,
  Plug,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Unplug,
  Wrench,
  type LucideIcon,
} from "lucide-react"

import { CollapsibleCodeBlock, formatPayload } from "@/components/code-block"
import { devicePlatformLabel } from "@/components/device-platform"
import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import type { ActivityEntry, ActivityOutcome } from "@/lib/activity"
import { clientLogoForName } from "@/lib/clients"
import { formatDetailedDateTime, formatDuration } from "@/lib/format"
import { cn } from "@/lib/utils"

export const outcomes: Record<ActivityOutcome, { label: string }> = {
  succeeded: { label: "Succeeded" },
  tool_error: { label: "Tool error" },
  failed: { label: "Failed" },
  timed_out: { label: "Timed out" },
  cancelled: { label: "Cancelled" },
  disconnected: { label: "Disconnected" },
  unavailable: { label: "Unavailable" },
}

const eventTitles: Partial<
  Record<NonNullable<ActivityEntry["eventType"]>, string>
> = {
  "device.registered": "Device paired",
  "device.revoked": "Device revoked",
  "device.connected": "Device connected",
  "device.disconnected": "Device disconnected",
  "device.catalog_changed": "Tools updated",
  "oauth.consent_stored": "App authorized",
  "oauth.consent_updated": "App auth updated",
  "oauth.consent_removed": "App auth removed",
  "oauth.client_registered": "App registered",
  "oauth.refresh_revoked": "Token revoked",
}

function entryIcon(entry: ActivityEntry): {
  icon: LucideIcon
  tone: string
} {
  if (entry.kind === "run") {
    return {
      icon: Code2,
      tone: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
    }
  }
  if (entry.kind === "call") {
    const name = (entry.toolName ?? "").toLowerCase()
    if (name === "read" || name.endsWith(".read") || name.endsWith("_read")) {
      return {
        icon: FileText,
        tone: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
      }
    }
    if (
      name === "write" ||
      name.endsWith(".write") ||
      name.endsWith("_write")
    ) {
      return {
        icon: FilePlus2,
        tone: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
      }
    }
    if (name === "edit" || name.endsWith(".edit") || name.endsWith("_edit")) {
      return {
        icon: FilePenLine,
        tone: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      }
    }
    if (
      name === "bash" ||
      name === "shell" ||
      name.endsWith(".bash") ||
      name.endsWith("_bash")
    ) {
      return {
        icon: Terminal,
        tone: "border-border bg-muted text-foreground",
      }
    }
    if (name.includes("browse")) {
      return {
        icon: Globe,
        tone: "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
      }
    }
    if (name.includes("codemode")) {
      return {
        icon: Code2,
        tone: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
      }
    }
    return {
      icon: Wrench,
      tone: "border-border bg-muted/60 text-muted-foreground",
    }
  }
  if (entry.kind === "device") {
    switch (entry.eventType) {
      case "device.connected":
        return {
          icon: Plug,
          tone: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        }
      case "device.disconnected":
      case "device.revoked":
        return {
          icon: Unplug,
          tone: "border-border bg-muted/60 text-muted-foreground",
        }
      case "device.catalog_changed":
        return {
          icon: RefreshCw,
          tone: "border-border bg-muted/60 text-muted-foreground",
        }
      default:
        return {
          icon: Monitor,
          tone: "border-border bg-muted/60 text-muted-foreground",
        }
    }
  }
  if (entry.eventType === "oauth.consent_stored") {
    return {
      icon: ShieldCheck,
      tone: "border-border bg-muted/60 text-muted-foreground",
    }
  }
  return {
    icon: KeyRound,
    tone: "border-border bg-muted/60 text-muted-foreground",
  }
}

function dateTime(at: number) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {formatDetailedDateTime(at)}
    </time>
  )
}

function callBounds(call: ActivityEntry): { start: number; end: number } {
  const start =
    call.startedAt ??
    (call.endedAt !== undefined && call.durationMs !== undefined
      ? call.endedAt - call.durationMs
      : call.at)
  const end =
    call.endedAt ??
    (call.durationMs !== undefined ? start + call.durationMs : start)
  return { start, end: Math.max(start, end) }
}

function spanGeometry(
  call: ActivityEntry,
  runStart: number,
  runSpanMs: number
): { leftPct: number; widthPct: number } | null {
  if (runSpanMs <= 0) return null
  const { start, end } = callBounds(call)
  const clampedStart = Math.max(runStart, Math.min(start, runStart + runSpanMs))
  const clampedEnd = Math.max(clampedStart, Math.min(end, runStart + runSpanMs))
  const leftPct = ((clampedStart - runStart) / runSpanMs) * 100
  const rawWidthPct = ((clampedEnd - clampedStart) / runSpanMs) * 100
  return {
    leftPct: Math.max(0, Math.min(leftPct, 96)),
    widthPct: Math.max(3, Math.min(rawWidthPct, 100 - leftPct)),
  }
}

function CallSpanRow({
  call,
  runStart,
  runSpanMs,
}: {
  call: ActivityEntry
  runStart: number
  runSpanMs: number
}) {
  const [expanded, setExpanded] = useState(false)
  const { icon: Icon, tone } = entryIcon(call)
  const span = spanGeometry(call, runStart, runSpanMs)
  const hasArgs = call.arguments !== undefined
  const hasOutput = call.output !== undefined
  const hasDetail = call.detail !== undefined
  const hasPayloads = hasArgs || hasOutput || hasDetail
  const isError = call.outcome !== undefined && call.outcome !== "succeeded"
  const isSuccess = call.outcome === "succeeded"

  return (
    <div className="relative flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center gap-2">
        <span
          className="absolute top-4.5 -left-3.25 h-px w-2.5 bg-border"
          aria-hidden="true"
        />
        {hasPayloads ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-label={`Toggle details for ${call.toolName ?? "tool call"}`}
            className="flex min-w-0 flex-1 items-center gap-2 text-left transition-opacity hover:opacity-85"
          >
            <ChevronRight
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform",
                expanded && "rotate-90"
              )}
            />
            <span
              className={cn(
                "flex size-5.5 shrink-0 items-center justify-center rounded border",
                tone
              )}
              aria-hidden="true"
            >
              <Icon className="size-3" />
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-foreground">
              {call.toolName ?? "Tool call"}
            </span>
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 pl-5">
            <span
              className={cn(
                "flex size-5.5 shrink-0 items-center justify-center rounded border",
                tone
              )}
              aria-hidden="true"
            >
              <Icon className="size-3" />
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-foreground">
              {call.toolName ?? "Tool call"}
            </span>
          </div>
        )}

        {call.operation === "discovery" && (
          <span className="hidden rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline">
            discovery
          </span>
        )}

        {span && (
          <div
            className="relative hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block md:w-32"
            aria-hidden="true"
          >
            <div
              className={cn(
                "absolute inset-y-0 rounded-full",
                isError
                  ? "bg-destructive"
                  : isSuccess
                    ? "bg-success"
                    : "bg-muted-foreground/50"
              )}
              style={{
                left: `${span.leftPct}%`,
                width: `${span.widthPct}%`,
              }}
            />
          </div>
        )}

        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            isError
              ? "bg-destructive"
              : isSuccess
                ? "bg-success"
                : "bg-muted-foreground/40"
          )}
          title={call.outcome ? outcomes[call.outcome].label : "Incomplete"}
          aria-label={
            call.outcome ? outcomes[call.outcome].label : "Incomplete"
          }
        />

        <span className="w-12 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
          {call.durationMs !== undefined
            ? formatDuration(call.durationMs)
            : "—"}
        </span>
      </div>

      {expanded && hasPayloads && (
        <div className="ml-5 flex flex-col gap-1.5 pb-1">
          {hasArgs &&
            (() => {
              const payload = formatPayload(call.arguments)
              return (
                <CollapsibleCodeBlock
                  label="Arguments"
                  code={payload.code}
                  language={payload.language}
                  defaultOpen={false}
                />
              )
            })()}
          {hasOutput &&
            (() => {
              const payload = formatPayload(call.output)
              return (
                <CollapsibleCodeBlock
                  label="Output"
                  code={payload.code}
                  language={payload.language}
                  defaultOpen={false}
                />
              )
            })()}
          {hasDetail &&
            (() => {
              const payload = formatPayload(call.detail)
              return (
                <CollapsibleCodeBlock
                  label="Error"
                  code={payload.code}
                  language={payload.language}
                  tone="error"
                  defaultOpen={false}
                />
              )
            })()}
        </div>
      )}
    </div>
  )
}

export function ActivityEntryCard({
  entry,
  childCalls = [],
  clientName,
}: {
  entry: ActivityEntry
  childCalls?: ActivityEntry[]
  clientName?: string
}) {
  const [open, setOpen] = useState(false)
  const { kind, outcome, deviceId, eventType } = entry
  const clientLogo = clientLogoForName(clientName)
  const isCall = kind === "call"
  const isRun = kind === "run"
  const { icon: Icon, tone } = entryIcon(entry)
  const title = isCall
    ? (entry.toolName ?? "Tool call")
    : isRun
      ? "codemode"
      : ((eventType && eventTitles[eventType]) ?? "Activity event")

  const hasCode =
    isRun && typeof entry.code === "string" && entry.code.length > 0
  const hasArgs = isCall && entry.arguments !== undefined
  const hasOutput = (isCall || isRun) && entry.output !== undefined
  const hasDetail = (isCall || isRun) && entry.detail !== undefined
  const hasTree = isRun && childCalls.length > 0
  const expandable = hasCode || hasArgs || hasOutput || hasDetail || hasTree

  const failedChildCount = childCalls.filter(
    (call) => call.outcome && call.outcome !== "succeeded"
  ).length

  const uniqueDevices = isRun
    ? [
        ...new Map(
          childCalls
            .filter((call) => call.deviceId)
            .map((call) => [
              call.deviceId!,
              {
                id: call.deviceId!,
                name: call.deviceName ?? call.deviceId!,
                platform: call.platform,
              },
            ])
        ).values(),
      ]
    : []

  const runBounds = (() => {
    if (!isRun) return { start: 0, spanMs: 0 }
    const start =
      entry.startedAt ??
      (childCalls.length ? callBounds(childCalls[0]).start : entry.at)
    const endedCandidates = [
      entry.endedAt ??
        (entry.durationMs !== undefined ? start + entry.durationMs : start),
      ...childCalls.map((call) => callBounds(call).end),
    ]
    const end = Math.max(start, ...endedCandidates)
    return { start, spanMs: Math.max(entry.durationMs ?? 0, end - start) }
  })()

  return (
    <Card size="sm" className="py-0">
      <div className="px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {expandable ? (
              <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                className="flex min-w-0 flex-1 items-center gap-2 text-left transition-opacity hover:opacity-85"
              >
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    open && "rotate-90"
                  )}
                />
                <span
                  className={cn(
                    "flex size-6.5 shrink-0 items-center justify-center rounded-md border",
                    tone
                  )}
                  aria-hidden="true"
                >
                  <Icon className="size-3.5" />
                </span>
                <span
                  className={cn(
                    "truncate text-sm font-medium text-foreground",
                    (isCall || isRun) && "font-mono"
                  )}
                >
                  {title}
                </span>
                {hasTree && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    · {childCalls.length}{" "}
                    {childCalls.length === 1 ? "call" : "calls"}
                    {failedChildCount > 0 && (
                      <span className="text-destructive">
                        {" "}
                        ({failedChildCount} err)
                      </span>
                    )}
                  </span>
                )}
                {hasCode && (
                  <span className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
                    src
                  </span>
                )}
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={cn(
                    "flex size-6.5 shrink-0 items-center justify-center rounded-md border",
                    tone
                  )}
                  aria-hidden="true"
                >
                  <Icon className="size-3.5" />
                </span>
                <span
                  className={cn(
                    "truncate text-sm font-medium text-foreground",
                    (isCall || isRun) && "font-mono"
                  )}
                >
                  {title}
                </span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {entry.durationMs !== undefined && (
              <span
                className="font-mono text-xs text-muted-foreground"
                aria-label={`Duration ${formatDuration(entry.durationMs)}`}
              >
                {formatDuration(entry.durationMs)}
              </span>
            )}
            {outcome && (
              <Badge
                variant={outcome === "succeeded" ? "success" : "destructive"}
              >
                {outcomes[outcome].label}
              </Badge>
            )}
            {!outcome && (isCall || isRun) && (
              <Badge variant="outline">Incomplete</Badge>
            )}
          </div>
        </div>

        <div
          className={cn(
            "mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground",
            expandable ? "pl-14" : "pl-8.5"
          )}
        >
          <span>{dateTime(entry.startedAt ?? entry.at)}</span>
          {deviceId && (
            <>
              <span aria-hidden="true">·</span>
              <Link
                to="/dashboard"
                search={{ view: "activity", deviceId }}
                aria-label={`Filter activity for ${entry.deviceName ?? deviceId}`}
                className="text-link"
              >
                {entry.deviceName ?? deviceId}
              </Link>
              {entry.platform && (
                <span>({devicePlatformLabel(entry.platform)})</span>
              )}
            </>
          )}
          {uniqueDevices.map((device) => (
            <span key={device.id} className="inline-flex items-center gap-1">
              <span aria-hidden="true">·</span>
              <Link
                to="/dashboard"
                search={{ view: "activity", deviceId: device.id }}
                aria-label={`Filter activity for ${device.name}`}
                className="text-link"
              >
                {device.name}
              </Link>
            </span>
          ))}
          {clientName && (
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true">·</span>
              {clientLogo && (
                <img
                  src={clientLogo}
                  alt=""
                  className="size-3.5 shrink-0 object-contain opacity-80 dark:invert"
                />
              )}
              <span>{clientName}</span>
            </span>
          )}
          {entry.timeoutLimitMs !== undefined && (
            <>
              <span aria-hidden="true">·</span>
              <span>Limit {formatDuration(entry.timeoutLimitMs)}</span>
            </>
          )}
          {entry.toolCount !== undefined && (
            <>
              <span aria-hidden="true">·</span>
              <span>{entry.toolCount} tools</span>
            </>
          )}
        </div>
      </div>

      {open && expandable && (
        <div className="flex flex-col gap-2 border-t border-border/70 bg-muted/15 px-3.5 py-2.5">
          {hasCode && (
            <CollapsibleCodeBlock
              label="Code"
              code={entry.code!}
              language="js"
              defaultOpen={false}
            />
          )}

          {hasTree && (
            <div className="ml-3 flex flex-col border-l border-border pl-3">
              {childCalls.map((call) => (
                <CallSpanRow
                  key={call.id}
                  call={call}
                  runStart={runBounds.start}
                  runSpanMs={runBounds.spanMs}
                />
              ))}
            </div>
          )}

          {hasArgs &&
            (() => {
              const payload = formatPayload(entry.arguments)
              return (
                <CollapsibleCodeBlock
                  label="Arguments"
                  code={payload.code}
                  language={payload.language}
                  defaultOpen={false}
                />
              )
            })()}
          {hasOutput &&
            (() => {
              const payload = formatPayload(entry.output)
              return (
                <CollapsibleCodeBlock
                  label="Output"
                  code={payload.code}
                  language={payload.language}
                  defaultOpen={false}
                />
              )
            })()}
          {hasDetail &&
            (() => {
              const payload = formatPayload(entry.detail)
              return (
                <CollapsibleCodeBlock
                  label="Error"
                  code={payload.code}
                  language={payload.language}
                  tone="error"
                  defaultOpen={false}
                />
              )
            })()}
        </div>
      )}
    </Card>
  )
}
