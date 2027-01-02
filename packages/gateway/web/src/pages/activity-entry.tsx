import { Link } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  Code2Icon,
  FilePenLineIcon,
  FilePlus2Icon,
  FileTextIcon,
  GlobeIcon,
  KeyRoundIcon,
  MonitorIcon,
  PlugIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UnplugIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react"

import { CollapsibleCodeBlock, formatPayload } from "@/components/code-block"
import { devicePlatformLabel } from "@/components/device-platform"
import { ClientLogo } from "@/components/page-chrome"
import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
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
      icon: Code2Icon,
      tone: "border-kind-codemode/30 bg-kind-codemode/10 text-kind-codemode",
    }
  }
  if (entry.kind === "call") {
    const name = (entry.toolName ?? "").toLowerCase()
    if (name === "read" || name.endsWith(".read") || name.endsWith("_read")) {
      return {
        icon: FileTextIcon,
        tone: "border-kind-mcp/30 bg-kind-mcp/10 text-kind-mcp",
      }
    }
    if (
      name === "write" ||
      name.endsWith(".write") ||
      name.endsWith("_write")
    ) {
      return {
        icon: FilePlus2Icon,
        tone: "border-kind-device/30 bg-kind-device/10 text-kind-device",
      }
    }
    if (name === "edit" || name.endsWith(".edit") || name.endsWith("_edit")) {
      return {
        icon: FilePenLineIcon,
        tone: "border-kind-skill/30 bg-kind-skill/10 text-kind-skill",
      }
    }
    if (
      name === "bash" ||
      name === "shell" ||
      name.endsWith(".bash") ||
      name.endsWith("_bash")
    ) {
      return {
        icon: TerminalIcon,
        tone: "border-border bg-muted text-foreground",
      }
    }
    if (name.includes("browse")) {
      return {
        icon: GlobeIcon,
        tone: "border-kind-mcp/30 bg-kind-mcp/10 text-kind-mcp",
      }
    }
    if (name.includes("codemode")) {
      return {
        icon: Code2Icon,
        tone: "border-kind-codemode/30 bg-kind-codemode/10 text-kind-codemode",
      }
    }
    return {
      icon: WrenchIcon,
      tone: "border-border bg-muted text-muted-foreground",
    }
  }
  if (entry.kind === "device") {
    switch (entry.eventType) {
      case "device.connected":
        return {
          icon: PlugIcon,
          tone: "border-kind-device/30 bg-kind-device/10 text-kind-device",
        }
      case "device.disconnected":
      case "device.revoked":
        return {
          icon: UnplugIcon,
          tone: "border-border bg-muted text-muted-foreground",
        }
      case "device.catalog_changed":
        return {
          icon: RefreshCwIcon,
          tone: "border-border bg-muted text-muted-foreground",
        }
      default:
        return {
          icon: MonitorIcon,
          tone: "border-border bg-muted text-muted-foreground",
        }
    }
  }
  if (entry.eventType === "oauth.consent_stored") {
    return {
      icon: ShieldCheckIcon,
      tone: "border-border bg-muted text-muted-foreground",
    }
  }
  return {
    icon: KeyRoundIcon,
    tone: "border-border bg-muted text-muted-foreground",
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
  const { icon: Icon, tone } = entryIcon(call)
  const span = spanGeometry(call, runStart, runSpanMs)
  const hasArgs = call.arguments !== undefined
  const hasOutput = call.output !== undefined
  const hasDetail = call.detail !== undefined
  const hasPayloads = hasArgs || hasOutput || hasDetail
  const isError = call.outcome !== undefined && call.outcome !== "succeeded"
  const isSuccess = call.outcome === "succeeded"
  const outcomeLabel = call.outcome ? outcomes[call.outcome].label : "Incomplete"

  return (
    <Collapsible className="relative flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center gap-2">
        <span
          className="absolute top-4.5 -left-3.25 h-px w-2.5 bg-border"
          aria-hidden="true"
        />
        {hasPayloads ? (
          <CollapsibleTrigger
            aria-label={`Toggle details for ${call.toolName ?? "tool call"}`}
            className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left transition-opacity hover:opacity-80"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90"
            />
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-md border",
                tone
              )}
              aria-hidden="true"
            >
              <Icon className="size-3" />
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-foreground">
              {call.toolName ?? "Tool call"}
            </span>
          </CollapsibleTrigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="size-3.5 shrink-0" aria-hidden="true" />
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-md border",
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

        {call.operation === "discovery" ? (
          <Badge
            variant="outline"
            className="hidden h-5 px-1.5 text-xs font-normal text-muted-foreground sm:inline-flex"
          >
            discovery
          </Badge>
        ) : null}

        {span ? (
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
        ) : null}

        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full" />
            }
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                isError
                  ? "bg-destructive"
                  : isSuccess
                    ? "bg-success"
                    : "bg-muted-foreground/40"
              )}
              aria-hidden="true"
            />
            <span className="sr-only">{outcomeLabel}</span>
          </TooltipTrigger>
          <TooltipContent>{outcomeLabel}</TooltipContent>
        </Tooltip>

        <span className="w-14 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
          {call.durationMs !== undefined
            ? formatDuration(call.durationMs)
            : "—"}
        </span>
      </div>

      {hasPayloads ? (
        <CollapsibleContent className="ml-5.5 flex flex-col gap-1.5 pb-1">
          {hasArgs
            ? (() => {
                const payload = formatPayload(call.arguments)
                return (
                  <CollapsibleCodeBlock
                    label="Arguments"
                    code={payload.code}
                    language={payload.language}
                    defaultOpen={false}
                  />
                )
              })()
            : null}
          {hasOutput
            ? (() => {
                const payload = formatPayload(call.output)
                return (
                  <CollapsibleCodeBlock
                    label="Output"
                    code={payload.code}
                    language={payload.language}
                    defaultOpen={false}
                  />
                )
              })()
            : null}
          {hasDetail
            ? (() => {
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
              })()
            : null}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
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

  const headerContent = (
    <div className="flex items-start gap-2.5 px-3.5 py-2.5">
      <span
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border",
          tone
        )}
        aria-hidden="true"
      >
        <Icon className="size-3.5" />
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center justify-between gap-2.5">
          {expandable ? (
            <CollapsibleTrigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left transition-opacity hover:opacity-80">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90"
              />
              <span
                className={cn(
                  "truncate text-sm font-medium text-foreground",
                  (isCall || isRun) && "font-mono"
                )}
              >
                {title}
              </span>
              {hasTree ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  · {childCalls.length}{" "}
                  {childCalls.length === 1 ? "call" : "calls"}
                  {failedChildCount > 0 ? (
                    <span className="text-destructive">
                      {" "}
                      ({failedChildCount} err)
                    </span>
                  ) : null}
                </span>
              ) : null}
              {hasCode ? (
                <Badge
                  variant="outline"
                  className="hidden h-5 shrink-0 px-1.5 font-mono text-xs font-normal text-muted-foreground sm:inline-flex"
                >
                  src
                </Badge>
              ) : null}
            </CollapsibleTrigger>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2">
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

          <div className="flex shrink-0 items-center gap-2">
            {entry.durationMs !== undefined ? (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                <span className="sr-only">Duration </span>
                {formatDuration(entry.durationMs)}
              </span>
            ) : null}
            {outcome ? (
              <Badge
                variant={outcome === "succeeded" ? "success" : "destructive"}
              >
                {outcomes[outcome].label}
              </Badge>
            ) : null}
            {!outcome && (isCall || isRun) ? (
              <Badge variant="outline">Incomplete</Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{dateTime(entry.startedAt ?? entry.at)}</span>
          {deviceId ? (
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
              {entry.platform ? (
                <span>({devicePlatformLabel(entry.platform)})</span>
              ) : null}
            </>
          ) : null}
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
          {clientName ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true">·</span>
              {clientLogo ? (
                <ClientLogo
                  src={clientLogo}
                  className="size-3.5 text-muted-foreground"
                />
              ) : null}
              <span>{clientName}</span>
            </span>
          ) : null}
          {entry.timeoutLimitMs !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Limit {formatDuration(entry.timeoutLimitMs)}
              </span>
            </>
          ) : null}
          {entry.toolCount !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{entry.toolCount} tools</span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )

  return (
    <Card size="sm" brackets={false} className="gap-0 py-0">
      {expandable ? (
        <Collapsible>
          {headerContent}
          <CollapsibleContent className="flex flex-col gap-2 border-t border-border bg-muted/30 px-3.5 py-3">
            {hasCode ? (
              <CollapsibleCodeBlock
                label="Code"
                code={entry.code!}
                language="js"
                defaultOpen={false}
              />
            ) : null}

            {hasTree ? (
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
            ) : null}

            {hasArgs
              ? (() => {
                  const payload = formatPayload(entry.arguments)
                  return (
                    <CollapsibleCodeBlock
                      label="Arguments"
                      code={payload.code}
                      language={payload.language}
                      defaultOpen={false}
                    />
                  )
                })()
              : null}
            {hasOutput
              ? (() => {
                  const payload = formatPayload(entry.output)
                  return (
                    <CollapsibleCodeBlock
                      label="Output"
                      code={payload.code}
                      language={payload.language}
                      defaultOpen={false}
                    />
                  )
                })()
              : null}
            {hasDetail
              ? (() => {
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
                })()
              : null}
          </CollapsibleContent>
        </Collapsible>
      ) : (
        headerContent
      )}
    </Card>
  )
}
