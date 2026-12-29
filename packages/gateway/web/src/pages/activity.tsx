import { ActivityIcon, RefreshCwIcon } from "lucide-react"
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useSearch } from "@tanstack/react-router"

import { ActivityEntriesSkeleton } from "@/components/loading-skeletons"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { errorMessage, request } from "@/lib/api"
import {
  activityEntries,
  activityOutcome,
  activityResponse,
  type ActivityEntry,
} from "@/lib/activity"
import { dashboardSessionQuery } from "@/lib/query-client"
import { ActivityEntryCard, outcomes } from "@/pages/activity-entry"

const pageSize = 50

function loadActivityPage(cursor: string | null, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(pageSize) })
  if (cursor) params.set("cursor", cursor)
  return request(`/api/activity?${params}`, activityResponse, { signal })
}

export function ActivityPage({ ownerId }: { ownerId: string }) {
  const { deviceId = "", runId = "" } = useSearch({ from: "/dashboard" })
  const [query, setQuery] = useState("")
  const [outcome, setOutcome] = useState("")
  const [kind, setKind] = useState("")
  const queryClient = useQueryClient()
  const queryKey = ["activity", ownerId] as const
  const activityQuery = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => loadActivityPage(pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
    meta: { requiresSession: true, ownerId },
  })
  const refreshMutation = useMutation({
    mutationFn: () =>
      queryClient.fetchQuery({
        queryKey: ["activity-latest", ownerId],
        queryFn: ({ signal }) => loadActivityPage(null, signal),
        staleTime: 0,
        gcTime: 0,
        meta: { requiresSession: true },
      }),
    onSuccess(page) {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id ===
        ownerId
      ) {
        queryClient.setQueryData(queryKey, {
          pages: [page],
          pageParams: [null],
        })
      }
    },
  })
  const events = useMemo(() => {
    const loaded =
      activityQuery.data?.pages.flatMap((page) => page.events) ?? []
    return [...new Map(loaded.map((event) => [event.id, event])).values()]
  }, [activityQuery.data])
  const enabled = refreshMutation.isError
    ? null
    : (activityQuery.data?.pages.at(-1)?.enabled ?? null)
  const nextCursor = activityQuery.data?.pages.at(-1)?.nextCursor ?? null
  const loading = activityQuery.isPending
  const refreshing =
    refreshMutation.isPending ||
    (activityQuery.isFetching && !activityQuery.isFetchingNextPage)
  const loadingOlder = activityQuery.isFetchingNextPage
  const currentError = refreshMutation.error ?? activityQuery.error
  const error = currentError
    ? {
        message: errorMessage(currentError),
        older: !refreshMutation.error && activityQuery.isFetchNextPageError,
      }
    : null

  function refresh() {
    if (activityQuery.isFetching || refreshMutation.isPending) return
    refreshMutation.mutate()
  }

  async function loadOlder() {
    if (!nextCursor || activityQuery.isFetching || refreshMutation.isPending)
      return
    refreshMutation.reset()
    await activityQuery.fetchNextPage({ cancelRefetch: false })
  }

  const entries = useMemo(() => activityEntries(events), [events])
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return entries.filter((entry) => {
      if (deviceId && entry.deviceId !== deviceId) return false
      if (runId && entry.executionId !== runId) return false
      if (kind && entry.kind !== kind) return false
      if (outcome && entry.outcome !== outcome) return false
      if (needle) {
        const searchable = [
          entry.toolName,
          entry.oauthAppId,
          entry.deviceName,
          entry.deviceId,
          entry.platform,
          entry.executionId,
        ]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase()
        if (!searchable.includes(needle)) return false
      }
      return true
    })
  }, [deviceId, entries, kind, outcome, query, runId])

  const runSummaries = useMemo(() => {
    const callsByRun = new Map<string, ActivityEntry[]>()
    for (const entry of entries) {
      if (entry.kind !== "call" || !entry.executionId) continue
      const calls = callsByRun.get(entry.executionId) ?? []
      calls.push(entry)
      callsByRun.set(entry.executionId, calls)
    }
    return new Map(
      entries
        .filter((entry) => entry.kind === "run")
        .map((entry) => {
          const calls = callsByRun.get(entry.executionId ?? entry.id) ?? []
          return [
            entry.id,
            {
              relatedCallCount: calls.length,
              failedCallCount: calls.filter(
                (call) => call.outcome && call.outcome !== "succeeded"
              ).length,
            },
          ] as const
        })
    )
  }, [entries])

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="workspace-title">Activity</h1>
            <span
              className={
                enabled
                  ? "text-sm text-success"
                  : "text-sm text-muted-foreground"
              }
              aria-live="polite"
            >
              {enabled === null
                ? loading
                  ? "Checking recording…"
                  : "Recording status unavailable"
                : `Recording ${enabled ? "on" : "off"}`}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            Call summaries, runs, and account events.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="lg"
          onClick={() => void refresh()}
          disabled={loading || refreshing || loadingOlder}
        >
          {refreshing ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
          )}
          {refreshing ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{error.message}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void (error.older ? loadOlder() : refresh())}
              disabled={refreshing || loadingOlder}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {enabled === false ? (
        <Alert>
          <AlertDescription>
            You can still browse previously recorded events.
          </AlertDescription>
        </Alert>
      ) : null}

      {runId ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span className="wrap-anywhere">
              Showing run <code>{runId}</code> and its calls in the loaded
              history.
            </span>
            <Link
              to="/dashboard"
              search={{ view: "activity" }}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Clear run filter
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {deviceId ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span className="wrap-anywhere">
              Filtering loaded history for device <code>{deviceId}</code>.
            </span>
            <Link
              to="/dashboard"
              search={{ view: "activity" }}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Clear device filter
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card frame="inset">
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>
            Newest first. Filters search loaded events.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup className="grid gap-3 min-[360px]:grid-cols-2 sm:grid-cols-[minmax(0,2fr)_1fr_1fr]">
            <Field className="min-[360px]:col-span-2 sm:col-span-1">
              <FieldLabel htmlFor="activity-search">
                Search tool, app, or device
              </FieldLabel>
              <Input
                id="activity-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search loaded activity"
              />
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor="activity-kind">Event type</FieldLabel>
              <NativeSelect
                id="activity-kind"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
                className="w-full"
              >
                <NativeSelectOption value="">All activity</NativeSelectOption>
                <NativeSelectOption value="call">Calls</NativeSelectOption>
                <NativeSelectOption value="run">Runs</NativeSelectOption>
                <NativeSelectOption value="device">
                  Device changes
                </NativeSelectOption>
                <NativeSelectOption value="oauth">OAuth</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor="activity-outcome">Outcome</FieldLabel>
              <NativeSelect
                id="activity-outcome"
                value={outcome}
                onChange={(event) => setOutcome(event.target.value)}
                className="w-full"
              >
                <NativeSelectOption value="">Any outcome</NativeSelectOption>
                {activityOutcome.options.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {outcomes[value].label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3">
        {loading ? (
          <>
            <p className="sr-only" role="status">
              Loading activity…
            </p>
            <ActivityEntriesSkeleton />
          </>
        ) : filtered.length ? (
          <ol className="flex flex-col gap-3">
            {filtered.map((entry) => {
              const summary = runSummaries.get(entry.id)
              return (
                <li key={`${entry.kind}:${entry.id}`}>
                  <ActivityEntryCard
                    entry={entry}
                    relatedCallCount={summary?.relatedCallCount}
                    failedCallCount={summary?.failedCallCount}
                  />
                </li>
              )
            })}
          </ol>
        ) : events.length ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ActivityIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No matching activity</EmptyTitle>
              <EmptyDescription>
                Adjust or clear the filters to see other loaded events.
              </EmptyDescription>
            </EmptyHeader>
            {nextCursor && (
              <p className="text-sm text-muted-foreground">
                Load older pages to search more history.
              </p>
            )}
          </Empty>
        ) : error ? null : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ActivityIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No activity recorded</EmptyTitle>
              <EmptyDescription>
                Gateway activity will appear here when events are available.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}

        {nextCursor ? (
          <div className="flex justify-center border-t pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadOlder()}
              disabled={loadingOlder || refreshing}
            >
              {loadingOlder ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : null}
              {loadingOlder ? "Loading older…" : "Load older"}
            </Button>
          </div>
        ) : events.length ? (
          <p className="border-t pt-4 text-center text-sm text-muted-foreground">
            You’ve reached the end of available history.
          </p>
        ) : null}
      </div>
    </section>
  )
}
