import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BlocksIcon,
  ChevronDownIcon,
  CircleAlertIcon,
} from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import { ErrorAlert, PageHeader, RefreshButton } from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardAction,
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
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { deviceDetailQuery, devicesQuery } from "@/lib/devices-query"
import { formatDateTime } from "@/lib/format"
import { dashboardSessionQuery } from "@/lib/query-client"
import {
  mcpServerSettingResponse,
  type DeviceDetail,
  type DeviceMcpServer,
} from "@/lib/schemas"
import { cn } from "@/lib/utils"

type DeviceDetailPageProps = {
  id: string
  ownerId: string
}

function updateCachedMcpServer(
  current: DeviceDetail | undefined,
  serverName: string,
  enabled: boolean
): DeviceDetail | undefined {
  if (!current) return current
  const mcpServers = current.mcpServers.flatMap((server) => {
    if (server.name !== serverName) return [server]
    if (!server.connected && enabled) return []
    return [{ ...server, enabled }]
  })
  return { ...current, mcpServers }
}

function McpServerRow({
  server,
  pending,
  onToggle,
}: {
  server: DeviceMcpServer
  pending: boolean
  onToggle: (name: string, enabled: boolean, connected: boolean) => void
}) {
  const switchId = useId()
  const descriptionId = useId()
  const showTitle = Boolean(server.title && server.title !== server.name)
  const description = server.description ?? server.instructionsSummary

  if (!server.connected) {
    return (
      <li
        aria-busy={pending || undefined}
        className="flex items-center justify-between gap-4 py-4 first:pt-1 last:pb-1"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-mono text-sm font-medium text-muted-foreground wrap-anywhere">
            {server.name}
          </span>
          <span className="text-xs text-muted-foreground">
            Hidden · not connected
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Allow ${server.name}`}
          onClick={() => onToggle(server.name, true, false)}
        >
          {pending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : null}
          Allow
        </Button>
      </li>
    )
  }

  return (
    <li
      aria-busy={pending || undefined}
      className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1"
    >
      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor={switchId}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer flex-col gap-1",
            pending && "cursor-not-allowed opacity-70"
          )}
        >
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className={cn(
                "font-mono text-sm font-medium wrap-anywhere",
                server.enabled ? "text-foreground" : "text-muted-foreground"
              )}
            >
              {server.name}
            </span>
            {showTitle ? (
              <span className="text-xs text-muted-foreground wrap-anywhere">
                {server.title}
              </span>
            ) : null}
          </span>
          {description ? (
            <span
              id={descriptionId}
              className="text-sm text-muted-foreground wrap-anywhere"
            >
              {description}
            </span>
          ) : null}
        </label>
        <div className="flex shrink-0 items-center gap-3">
          {pending ? <Spinner aria-hidden="true" /> : null}
          <Switch
            id={switchId}
            checked={server.enabled}
            disabled={pending}
            aria-describedby={description ? descriptionId : undefined}
            onCheckedChange={(checked) => onToggle(server.name, checked, true)}
          />
        </div>
      </div>

      {server.tools.length > 0 ? (
        <details className="group">
          <summary className="inline-flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm px-0.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
            {server.tools.length === 1
              ? "1 tool"
              : `${server.tools.length} tools`}
          </summary>
          <ul
            aria-label={`${server.name} tools`}
            className="mt-2 flex flex-col gap-2.5 border-l border-border pl-4"
          >
            {server.tools.map((tool) => (
              <li key={tool.name} className="flex flex-col gap-0.5">
                <code className="font-mono text-xs font-medium text-foreground wrap-anywhere">
                  {tool.name}
                </code>
                {tool.description ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {tool.description}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  )
}

export function DeviceDetailPage({ id, ownerId }: DeviceDetailPageProps) {
  const [pendingServers, setPendingServers] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [toggleError, setToggleError] = useState("")
  const [statusMessage, setStatusMessage] = useState("")
  const pendingCountRef = useRef(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const queryClient = useQueryClient()
  const query = deviceDetailQuery(ownerId, id)
  const {
    data: device,
    error: queryError,
    isPending,
    isFetching,
    refetch,
  } = useQuery({ ...query, refetchOnWindowFocus: "always" })

  const toggleMutation = useMutation({
    mutationFn: ({
      serverName,
      enabled,
    }: {
      serverName: string
      enabled: boolean
      connected: boolean
      mutationOwnerId: string
      mutationDeviceId: string
    }) =>
      request(
        `/api/devices/${encodeURIComponent(id)}/mcp-servers`,
        mcpServerSettingResponse,
        {
          method: "PATCH",
          body: JSON.stringify({ name: serverName, enabled }),
        }
      ),
    onMutate: ({ serverName }) => {
      pendingCountRef.current += 1
      setToggleError("")
      setPendingServers((current) => {
        const next = new Set(current)
        next.add(serverName)
        return next
      })
    },
    onSuccess: (updated, { connected, mutationOwnerId, mutationDeviceId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      queryClient.setQueryData<DeviceDetail>(
        deviceDetailQuery(mutationOwnerId, mutationDeviceId).queryKey,
        (current) =>
          updateCachedMcpServer(current, updated.name, updated.enabled)
      )
      if (mountedRef.current) {
        setStatusMessage(
          !connected
            ? `${updated.name} allowed`
            : updated.enabled
              ? `${updated.name} exposed`
              : `${updated.name} hidden`
        )
      }
      void queryClient.invalidateQueries({
        queryKey: devicesQuery(mutationOwnerId).queryKey,
      })
    },
    onError: (cause, { mutationOwnerId }) => {
      if (!mountedRef.current) return
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage()
        return
      }
      setToggleError(errorMessage(cause))
    },
    onSettled: (
      _data,
      _error,
      { serverName, mutationOwnerId, mutationDeviceId }
    ) => {
      pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
      if (mountedRef.current) {
        setPendingServers((current) => {
          if (!current.has(serverName)) return current
          const next = new Set(current)
          next.delete(serverName)
          return next
        })
      }
      if (
        pendingCountRef.current === 0 &&
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id ===
          mutationOwnerId
      ) {
        void queryClient.invalidateQueries({
          queryKey: deviceDetailQuery(mutationOwnerId, mutationDeviceId)
            .queryKey,
        })
      }
    },
  })

  const notFound = queryError instanceof ApiError && queryError.status === 404
  const loading = isPending
  const refreshing = isFetching && !isPending
  const error = queryError && !notFound ? errorMessage(queryError) : ""
  const connectedServers =
    device?.mcpServers.filter((server) => server.connected) ?? []
  const enabledConnectedCount = connectedServers.filter(
    (server) => server.enabled
  ).length

  function refresh() {
    if (loading || refreshing) return
    void refetch()
  }

  function handleToggle(
    serverName: string,
    enabled: boolean,
    connected: boolean
  ) {
    if (pendingServers.has(serverName)) return
    toggleMutation.mutate({
      serverName,
      enabled,
      connected,
      mutationOwnerId: ownerId,
      mutationDeviceId: id,
    })
  }

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        leading={
          <Link
            to="/dashboard"
            className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden="true" />
            Back to devices
          </Link>
        }
        title={device?.name ?? "Device details"}
        actions={
          <RefreshButton
            pending={refreshing}
            disabled={loading}
            onClick={refresh}
          />
        }
      />

      {error ? (
        <ErrorAlert
          message={error}
          onRetry={refresh}
          retryDisabled={refreshing}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-6">
          <p className="sr-only" role="status">
            Loading device…
          </p>
          <Card aria-hidden="true">
            <CardHeader>
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </CardHeader>
            <CardContent>
              <div className="grid gap-6 sm:grid-cols-2">
                {Array.from({ length: 3 }, (_, index) => (
                  <div key={index} className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-5 w-32 max-w-full" />
                  </div>
                ))}
              </div>
              <div className="mt-6 border-t pt-6">
                <Skeleton className="h-11 w-36" />
              </div>
            </CardContent>
          </Card>
          <Card aria-hidden="true">
            <CardHeader>
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {Array.from({ length: 2 }, (_, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between gap-4"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-36 max-w-full" />
                    <Skeleton className="h-3 w-56 max-w-full" />
                  </div>
                  <Skeleton className="h-7 w-12 rounded-full" />
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      ) : error ? null : notFound || !device ? (
        <Card frame="inset">
          <CardHeader>
            <CardTitle>
              <h2>Device not found</h2>
            </CardTitle>
            <CardDescription>
              This device may have been removed or may no longer be available.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/dashboard" className="text-link text-sm">
              Return to devices
            </Link>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card frame="inset">
            <CardHeader>
              <CardTitle>
                <h2>Device information</h2>
              </CardTitle>
              <CardDescription>Details for this paired device.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-6 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Status</dt>
                  <dd>
                    <DeviceConnectionStatus online={device.online} />
                  </dd>
                </div>
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Platform</dt>
                  <dd className="flex items-center gap-2 font-medium wrap-anywhere">
                    <DevicePlatformIcon platform={device.platform} />
                    {devicePlatformLabel(device.platform)}
                  </dd>
                </div>
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Added</dt>
                  <dd className="font-medium">
                    <time dateTime={device.createdAt}>
                      {formatDateTime(device.createdAt)}
                    </time>
                  </dd>
                </div>
              </dl>
              <div className="mt-6 border-t pt-6">
                <Link
                  to="/dashboard"
                  search={{ view: "activity", deviceId: id }}
                  className={buttonVariants({ size: "lg" })}
                >
                  View activity
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </div>
            </CardContent>
          </Card>

          <Card frame="inset">
            <CardHeader>
              <CardTitle>
                <h2>MCP servers</h2>
              </CardTitle>
              <CardDescription>
                Choose which servers apps can use.
              </CardDescription>
              {connectedServers.length > 0 ? (
                <CardAction>
                  <Badge variant="secondary">
                    {`${enabledConnectedCount} / ${connectedServers.length} on`}
                  </Badge>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="sr-only" role="status" aria-live="polite">
                {statusMessage}
              </p>

              {toggleError ? (
                <Alert variant="destructive">
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription>{toggleError}</AlertDescription>
                </Alert>
              ) : null}

              {device.online && device.mcpCatalogSupported === false ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <BlocksIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>Update Device MCP</EmptyTitle>
                    <EmptyDescription>
                      Update the app on this device to manage MCP servers.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : device.mcpServers.length === 0 ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <BlocksIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>
                      {device.online ? "No MCP servers" : "Device offline"}
                    </EmptyTitle>
                    <EmptyDescription>
                      {device.online
                        ? "Servers from mcp.json appear here automatically."
                        : "Connect this device to view its MCP servers."}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  {!device.online ? (
                    <Alert role="note">
                      <CircleAlertIcon aria-hidden="true" />
                      <AlertDescription>
                        Device offline. Showing saved hidden servers.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <ul
                    aria-label="MCP servers"
                    className="divide-y divide-border/70"
                  >
                    {device.mcpServers.map((server) => (
                      <McpServerRow
                        key={server.name}
                        server={server}
                        pending={pendingServers.has(server.name)}
                        onToggle={handleToggle}
                      />
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  )
}
