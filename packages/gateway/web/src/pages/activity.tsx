import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useSearch } from "@tanstack/react-router"
import { SearchIcon, XIcon } from "lucide-react"

import { EmptyStateArt } from "@/components/artwork"
import { ActivityEntriesSkeleton } from "@/components/loading-skeletons"
import { ErrorAlert, PageHeader, RefreshButton } from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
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

const kindItems = [
  { value: "all", label: "All activity" },
  { value: "run", label: "Code Mode runs" },
  { value: "call", label: "Calls" },
  { value: "device", label: "Device changes" },
  { value: "oauth", label: "OAuth" },
]

const outcomeItems = [
  { value: "all", label: "Any outcome" },
  ...activityOutcome.options.map((value) => ({
    value,
    label: outcomes[value].label,
  })),
]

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

  function clearFilters() {
    setQuery("")
    setKind("")
    setOutcome("")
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

  const hasFilters = Boolean(query || kind || outcome)
  const isFiltered = hasFilters || Boolean(deviceId)

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Activity"
        art="activity"
        meta={
          !loading && topLevel.length > 0 ? (
            <Badge variant="secondary" className="font-mono tabular-nums">
              {isFiltered
                ? `${filtered.length} of ${topLevel.length}`
                : topLevel.length}
            </Badge>
          ) : null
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
              Filtering loaded history for device{" "}
              <code className="font-mono text-xs">{deviceId}</code>.
            </span>
            <Button
              variant="outline"
              size="xs"
              nativeButton={false}
              render={<Link to="/dashboard" search={{ view: "activity" }} />}
            >
              Show all devices
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card size="sm">
        <CardContent className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <InputGroup className="flex-1">
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search tool, app, or device"
              aria-label="Search tool, app, or device"
            />
            {query ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                >
                  <XIcon aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>

          <Select
            items={kindItems}
            value={kind || "all"}
            onValueChange={(value) =>
              setKind(!value || value === "all" ? "" : value)
            }
          >
            <SelectTrigger aria-label="Event type" className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {kindItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>

          <Select
            items={outcomeItems}
            value={outcome || "all"}
            onValueChange={(value) =>
              setOutcome(!value || value === "all" ? "" : value)
            }
          >
            <SelectTrigger aria-label="Outcome" className="w-full sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {outcomeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>

          {hasFilters ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="shrink-0"
            >
              Clear filters
            </Button>
          ) : null}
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
          <Card>
            <CardContent>
              <Empty>
                <EmptyHeader>
                  <EmptyStateArt variant="activity" />
                  <EmptyTitle>No matching activity</EmptyTitle>
                  <EmptyDescription>
                    Adjust or clear the filters to see other loaded events.
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  {hasFilters ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={clearFilters}
                    >
                      Clear filters
                    </Button>
                  ) : null}
                  {nextCursor ? (
                    <p className="text-sm text-muted-foreground">
                      Load older pages to search more history.
                    </p>
                  ) : null}
                </EmptyContent>
              </Empty>
            </CardContent>
          </Card>
        ) : error ? null : (
          <Card>
            <CardContent>
              <Empty>
                <EmptyHeader>
                  <EmptyStateArt variant="activity" />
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
          <div className="flex justify-center border-t border-border pt-4">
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
          <p className="border-t border-border pt-4 text-center text-sm text-muted-foreground">
            You’ve reached the end of available history.
          </p>
        ) : null}
      </div>
    </section>
  )
}
