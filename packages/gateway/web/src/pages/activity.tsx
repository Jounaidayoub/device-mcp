import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useSearch } from "@tanstack/react-router"

import { EmptyStateArt } from "@/components/artwork"
import { ActivityEntriesSkeleton } from "@/components/loading-skeletons"
import { ErrorAlert, PageHeader, RefreshButton } from "@/components/page-chrome"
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
import { useClientNames } from "@/lib/clients"
import { dashboardSessionQuery } from "@/lib/query-client"
import { ActivityEntryCard, outcomes } from "@/pages/activity-entry"

const pageSize = 50

function loadActivityPage(cursor: string | null, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(pageSize) })
  if (cursor) params.set("cursor", cursor)
  return request(`/api/activity?${params}`, activityResponse, { signal })
}

function matchesEntry(
  entry: ActivityEntry,
  criteria: {
    deviceId: string
    kind: string
    outcome: string
    needle: string
    clientNames: Record<string, string>
  }
): boolean {
  if (criteria.deviceId && entry.deviceId !== criteria.deviceId) return false
  if (criteria.kind && entry.kind !== criteria.kind) return false
  if (criteria.outcome && entry.outcome !== criteria.outcome) return false
  if (criteria.needle) {
    const searchable = [
      entry.toolName,
      entry.oauthAppId ? criteria.clientNames[entry.oauthAppId] : undefined,
      entry.deviceName,
      entry.deviceId,
      entry.platform,
      entry.executionId,
      entry.code,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
    if (!searchable.includes(criteria.needle)) return false
  }
  return true
}

export function ActivityPage({ ownerId }: { ownerId: string }) {
  const { deviceId = "" } = useSearch({ from: "/dashboard" })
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
  const clientIds = useMemo(
    () =>
      entries
        .map((entry) => entry.oauthAppId)
        .filter((id): id is string => Boolean(id)),
    [entries]
  )
  const clientNamesQuery = useClientNames(ownerId, clientIds)
  const clientNames = useMemo(
    () => clientNamesQuery.data ?? {},
    [clientNamesQuery.data]
  )

  const { topLevel, callsByRun } = useMemo(() => {
    const runIds = new Set(
      entries
        .filter((entry) => entry.kind === "run")
        .map((entry) => entry.executionId ?? entry.id)
    )
    const grouped = new Map<string, ActivityEntry[]>()
    const roots: ActivityEntry[] = []

    for (const entry of entries) {
      if (
        entry.kind === "call" &&
        entry.executionId &&
        runIds.has(entry.executionId)
      ) {
        const list = grouped.get(entry.executionId) ?? []
        list.push(entry)
        grouped.set(entry.executionId, list)
        continue
      }
      roots.push(entry)
    }

    for (const list of grouped.values()) {
      list.sort(
        (left, right) =>
          (left.startedAt ?? left.at) - (right.startedAt ?? right.at) ||
          left.id.localeCompare(right.id)
      )
    }

    return { topLevel: roots, callsByRun: grouped }
  }, [entries])

  const filtered = useMemo(() => {
    const criteria = {
      deviceId,
      kind,
      outcome,
      needle: query.trim().toLocaleLowerCase(),
      clientNames,
    }
    return topLevel.filter((entry) => {
      if (entry.kind === "run") {
        const calls = callsByRun.get(entry.executionId ?? entry.id) ?? []
        if (matchesEntry(entry, criteria)) return true
        if (
          criteria.kind &&
          criteria.kind !== "run" &&
          criteria.kind !== "call"
        ) {
          return false
        }
        return calls.some((call) =>
          matchesEntry(call, {
            ...criteria,
            kind: criteria.kind === "run" ? "" : criteria.kind,
          })
        )
      }
      return matchesEntry(entry, criteria)
    })
  }, [callsByRun, clientNames, deviceId, kind, outcome, query, topLevel])

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Activity"
        art="activity"
        meta={
          <span
            className={
              enabled ? "text-sm text-success" : "text-sm text-muted-foreground"
            }
            aria-live="polite"
          >
            {enabled === null
              ? loading
                ? "Checking recording…"
                : "Recording status unavailable"
              : `Recording ${enabled ? "on" : "off"}`}
          </span>
        }
        description="Code Mode runs with nested tool spans, plus device and account events."
        actions={
          <RefreshButton
            pending={refreshing}
            disabled={loading || loadingOlder}
            onClick={refresh}
          />
        }
      />

      {error ? (
        <ErrorAlert
          message={error.message}
          onRetry={() => void (error.older ? loadOlder() : refresh())}
          retryDisabled={refreshing || loadingOlder}
        />
      ) : null}

      {enabled === false ? (
        <Alert>
          <AlertDescription>
            You can still browse previously recorded events.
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
              className="text-link text-sm"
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
                <NativeSelectOption value="run">
                  Code Mode runs
                </NativeSelectOption>
                <NativeSelectOption value="call">Calls</NativeSelectOption>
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

      <div className="flex flex-col gap-2">
        {loading ? (
          <>
            <p className="sr-only" role="status">
              Loading activity…
            </p>
            <ActivityEntriesSkeleton />
          </>
        ) : filtered.length ? (
          <ol className="flex flex-col gap-2">
            {filtered.map((entry) => (
              <li key={`${entry.kind}:${entry.id}`}>
                <ActivityEntryCard
                  entry={entry}
                  clientName={
                    entry.oauthAppId ? clientNames[entry.oauthAppId] : undefined
                  }
                  childCalls={
                    entry.kind === "run"
                      ? (callsByRun.get(entry.executionId ?? entry.id) ?? [])
                      : undefined
                  }
                />
              </li>
            ))}
          </ol>
        ) : events.length ? (
          <Card frame="inset">
            <CardContent>
              <Empty>
                <EmptyHeader>
                  <EmptyMedia>
                    <EmptyStateArt variant="activity" />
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
            </CardContent>
          </Card>
        ) : error ? null : (
          <Card frame="inset">
            <CardContent>
              <Empty>
                <EmptyHeader>
                  <EmptyMedia>
                    <EmptyStateArt variant="activity" />
                  </EmptyMedia>
                  <EmptyTitle>No activity recorded</EmptyTitle>
                  <EmptyDescription>
                    Gateway activity will appear here when events are available.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          </Card>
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
