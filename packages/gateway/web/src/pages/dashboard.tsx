import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react"

import { EmptyStateArt } from "@/components/artwork"
import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import {
  ConfirmRevokeDialog,
  ErrorAlert,
  PageHeader,
  RefreshButton,
} from "@/components/page-chrome"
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
import { Skeleton } from "@/components/ui/skeleton"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { devicesQuery } from "@/lib/devices-query"
import { formatDateTime } from "@/lib/format"
import { dashboardSessionQuery } from "@/lib/query-client"
import { emptyResponse, type Device } from "@/lib/schemas"

function deviceMetaParts(device: Device): ReactNode[] {
  const parts: ReactNode[] = [
    <span key="platform" className="wrap-anywhere">
      {devicePlatformLabel(device.platform)}
    </span>,
  ]

  if (device.online && device.mcpSummary && device.mcpSummary.total > 0) {
    const { enabled, total } = device.mcpSummary
    const label = total === 1 ? "MCP server" : "MCP servers"
    parts.push(
      <span key="mcp" className="font-mono tabular-nums">
        {enabled === total ? `${total} ${label}` : `${enabled}/${total} ${label}`}
      </span>
    )
  }

  if (device.online && device.skillSummary && device.skillSummary.total > 0) {
    const { enabled, total } = device.skillSummary
    const label = total === 1 ? "skill" : "skills"
    parts.push(
      <span key="skills" className="font-mono tabular-nums">
        {enabled === total ? `${total} ${label}` : `${enabled}/${total} ${label}`}
      </span>
    )
  }

  parts.push(
    <time key="created" dateTime={device.createdAt}>
      Paired {formatDateTime(device.createdAt)}
    </time>
  )

  return parts
}

export function DashboardPage({ ownerId }: { ownerId: string }) {
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null)
  const [revokeError, setRevokeError] = useState("")
  const addDeviceAction = useRef<HTMLAnchorElement>(null)
  const currentOwnerId = useRef<string | null>(ownerId)
  useEffect(() => {
    currentOwnerId.current = ownerId
    return () => {
      if (currentOwnerId.current === ownerId) currentOwnerId.current = null
    }
  }, [ownerId])
  const queryClient = useQueryClient()
  const query = devicesQuery(ownerId)
  const {
    data: devices,
    error: queryError,
    isPending,
    isFetching,
    refetch,
  } = useQuery({ ...query, refetchOnWindowFocus: "always" })
  const revokeMutation = useMutation({
    mutationFn: async ({
      device,
      ownerId: mutationOwnerId,
    }: {
      device: Device
      ownerId: string
    }) => {
      const mutationQuery = devicesQuery(mutationOwnerId)
      await queryClient.cancelQueries({ queryKey: mutationQuery.queryKey })
      try {
        await request(
          `/api/devices/${encodeURIComponent(device.id)}`,
          emptyResponse,
          { method: "DELETE" }
        )
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.status === 404)) throw cause
      }
      return { deviceId: device.id, ownerId: mutationOwnerId }
    },
    onSuccess: ({ deviceId, ownerId: mutationOwnerId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      )
        return
      queryClient.setQueryData<Device[]>(
        devicesQuery(mutationOwnerId).queryKey,
        (current) => current?.filter((device) => device.id !== deviceId)
      )
      if (currentOwnerId.current !== mutationOwnerId) return
      setSelectedDevice(null)
      requestAnimationFrame(() => addDeviceAction.current?.focus())
    },
    onError: (cause, { ownerId: mutationOwnerId }) => {
      if (currentOwnerId.current !== mutationOwnerId) return
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage()
        return
      }
      setRevokeError(errorMessage(cause))
    },
    onSettled: (_data, _error, { ownerId: mutationOwnerId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id ===
        mutationOwnerId
      ) {
        void queryClient.invalidateQueries({
          queryKey: devicesQuery(mutationOwnerId).queryKey,
        })
      }
    },
  })
  const revoking = revokeMutation.isPending
  const loading = isPending
  const refreshing = isFetching && !isPending
  const error = queryError ? errorMessage(queryError) : ""
  const empty = !error && devices?.length === 0
  const onlineCount = devices
    ? devices.filter((device) => device.online).length
    : 0

  function refresh() {
    if (loading || refreshing || revoking) return
    void refetch()
  }

  function revoke() {
    if (!selectedDevice || revoking) return
    setRevokeError("")
    revokeMutation.mutate({ device: selectedDevice, ownerId })
  }

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Devices"
        meta={
          devices && devices.length > 0 ? (
            <Badge variant="secondary" className="font-mono tabular-nums">
              {onlineCount > 0
                ? `${onlineCount} online · ${devices.length} total`
                : `${devices.length} ${devices.length === 1 ? "device" : "devices"}`}
            </Badge>
          ) : undefined
        }
        description={!empty ? "Manage your paired computers." : undefined}
        actions={
          !empty && (
            <>
              <Button
                size="sm"
                nativeButton={false}
                render={
                  <Link
                    ref={addDeviceAction}
                    to="/dashboard"
                    search={{ view: "setup" }}
                  />
                }
              >
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                Add a device
              </Button>
              <RefreshButton
                pending={refreshing}
                disabled={loading || revoking}
                onClick={refresh}
              />
            </>
          )
        }
      />

      {error ? (
        <ErrorAlert
          message={error}
          onRetry={refresh}
          retryDisabled={refreshing || revoking}
        />
      ) : null}

      {loading ? (
        <>
          <p className="sr-only" role="status">
            Loading devices…
          </p>
          <Card className="gap-0 overflow-hidden p-0">
            <ul aria-hidden="true" className="divide-y divide-border">
              {Array.from({ length: 3 }, (_, index) => (
                <li
                  key={index}
                  className="flex items-center gap-3.5 px-4 py-3 sm:px-5"
                >
                  <Skeleton className="size-9 shrink-0 rounded-sm" />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-44 max-w-full" />
                    <Skeleton className="h-3 w-56 max-w-full" />
                  </div>
                  <Skeleton className="h-7 w-16 rounded-sm" />
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : !devices ? null : devices.length === 0 ? (
        <Card>
          <CardContent>
            <Empty className="py-8">
              <EmptyHeader className="max-w-md">
                <EmptyStateArt variant="devices" />
                <EmptyTitle>
                  <h2 className="font-display text-2xl font-normal tracking-tight">
                    Add your first device
                  </h2>
                </EmptyTitle>
                <EmptyDescription>
                  Give any AI app access to your computer&apos;s tools, MCP
                  servers, and skills.
                </EmptyDescription>
              </EmptyHeader>
              <ol className="flex w-full max-w-sm flex-col gap-2 rounded-sm border border-border/70 bg-muted/40 p-4 text-left text-sm text-muted-foreground">
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                    1.
                  </span>
                  <span>Pair a device</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                    2.
                  </span>
                  <span>Review its MCP servers &amp; skills</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                    3.
                  </span>
                  <span>Connect any AI app</span>
                </li>
              </ol>
              <EmptyContent className="max-w-none flex-row flex-wrap justify-center">
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      ref={addDeviceAction}
                      to="/dashboard"
                      search={{ view: "setup" }}
                    />
                  }
                >
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  Add a device
                </Button>
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link to="/device" />}
                >
                  Enter pairing code
                </Button>
              </EmptyContent>
            </Empty>
          </CardContent>
        </Card>
      ) : (
        <Card className="gap-0 p-0">
          <ul aria-label="Paired devices" className="divide-y divide-border">
            {[...devices]
              .sort((a, b) => Number(b.online) - Number(a.online))
              .map((device) => {
                const metaParts = deviceMetaParts(device)
                return (
                  <li
                    key={device.id}
                    className="flex min-w-0 items-center gap-2 px-4 py-3 transition-colors hover:bg-muted/40 sm:px-5"
                  >
                    <Link
                      className="group flex min-w-0 flex-1 items-center gap-3.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      to="/dashboard"
                      search={{ device: device.id }}
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border/70 bg-muted text-foreground">
                        <DevicePlatformIcon platform={device.platform} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-foreground underline-offset-4 wrap-anywhere group-hover:underline">
                            {device.name}
                          </span>
                          <DeviceConnectionStatus
                            online={device.online}
                            size="sm"
                          />
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:gap-x-1.5">
                          {metaParts.map((part, index) => (
                            <Fragment key={index}>
                              {index > 0 ? (
                                <span
                                  aria-hidden="true"
                                  className="hidden sm:inline"
                                >
                                  ·
                                </span>
                              ) : null}
                              <span className="whitespace-nowrap">{part}</span>
                            </Fragment>
                          ))}
                        </span>
                      </span>
                    </Link>
                    <div className="flex shrink-0 items-center gap-1">
                      <ConfirmRevokeDialog
                        trigger={
                          <Button
                            variant="ghost"
                            size="sm"
                            className="hover:text-destructive"
                            aria-label={`Revoke ${device.name}`}
                            disabled={refreshing || revoking}
                          >
                            Revoke
                          </Button>
                        }
                        title="Revoke this device?"
                        description={
                          <span className="wrap-anywhere">
                            {device.name} will lose access to your account. This
                            cannot be undone.
                          </span>
                        }
                        confirmLabel="Revoke device"
                        pending={revoking}
                        error={revokeError}
                        open={selectedDevice?.id === device.id}
                        onOpenChange={(open) => {
                          if (revoking) return
                          setSelectedDevice(open ? device : null)
                          setRevokeError("")
                        }}
                        onConfirm={revoke}
                      />
                      <Link
                        to="/dashboard"
                        search={{ device: device.id }}
                        aria-hidden="true"
                        tabIndex={-1}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <ChevronRightIcon className="size-4" />
                      </Link>
                    </div>
                  </li>
                )
              })}
          </ul>
        </Card>
      )}
    </section>
  )
}
