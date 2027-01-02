import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { LaptopMinimalIcon, PlusIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import { ErrorAlert, PageHeader, RefreshButton } from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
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
import { cn } from "@/lib/utils"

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
        description={!empty ? "Manage your paired computers." : undefined}
        actions={
          !empty && (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                ref={addDeviceAction}
                to="/dashboard"
                search={{ view: "setup" }}
                className={buttonVariants({ size: "lg" })}
              >
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                Add a device
              </Link>
              <RefreshButton
                pending={refreshing}
                disabled={loading || revoking}
                onClick={refresh}
              />
            </div>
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
          <ul aria-hidden="true" className="divide-y divide-border/70">
            {Array.from({ length: 3 }, (_, index) => (
              <li
                key={index}
                className="flex min-h-14 items-center gap-3 px-3 sm:px-4"
              >
                <Skeleton className="size-8 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-40 max-w-full" />
                  <Skeleton className="h-3 w-28 max-w-full" />
                </div>
                <Skeleton className="h-4 w-12" />
              </li>
            ))}
          </ul>
        </>
      ) : !devices?.length ? (
        <Card frame="inset">
          <CardContent>
            {!devices ? (
              <p className="text-sm text-muted-foreground">
                The list is unavailable.
              </p>
            ) : (
              <Empty className="items-start p-0 text-left">
                <EmptyHeader className="max-w-none items-start text-left">
                  <EmptyMedia variant="icon" className="mb-0">
                    <LaptopMinimalIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <h2 className="text-lg">Add your first device</h2>
                  </EmptyTitle>
                  <EmptyDescription>
                    Give any AI app access to your computer&apos;s tools, MCP
                    servers, and skills.
                  </EmptyDescription>
                </EmptyHeader>
                <ol className="flex w-full max-w-md flex-col gap-2 text-sm text-muted-foreground">
                  <li className="flex items-baseline gap-2.5">
                    <span className="font-mono text-xs text-foreground tabular-nums">
                      1.
                    </span>
                    <span>Pair a device</span>
                  </li>
                  <li className="flex items-baseline gap-2.5">
                    <span className="font-mono text-xs text-foreground tabular-nums">
                      2.
                    </span>
                    <span>Review its MCPs &amp; skills</span>
                  </li>
                  <li className="flex items-baseline gap-2.5">
                    <span className="font-mono text-xs text-foreground tabular-nums">
                      3.
                    </span>
                    <span>Connect any AI app</span>
                  </li>
                </ol>
                <EmptyContent className="max-w-none flex-wrap items-start sm:flex-row sm:items-center">
                  <Link
                    ref={addDeviceAction}
                    to="/dashboard"
                    search={{ view: "setup" }}
                    className={buttonVariants({ size: "lg" })}
                  >
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    Add a device
                  </Link>
                  <Link
                    to="/device"
                    className={buttonVariants({
                      variant: "outline",
                      size: "lg",
                    })}
                  >
                    Enter a pairing code
                  </Link>
                </EmptyContent>
              </Empty>
            )}
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Paired devices" className="divide-y divide-border/70">
          {[...devices]
            .sort((a, b) => Number(b.online) - Number(a.online))
            .map((device) => (
              <li
                key={device.id}
                className={cn(
                  "flex min-w-0 items-center gap-2 border-l-2 px-3 py-1.5 sm:px-4",
                  device.online
                    ? "border-l-primary/70 bg-action/45"
                    : "border-l-transparent"
                )}
              >
                <Link
                  className="group flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md"
                  to="/dashboard"
                  search={{ device: device.id }}
                >
                  <span className="grid size-8 shrink-0 place-items-center text-muted-foreground">
                    <DevicePlatformIcon platform={device.platform} />
                  </span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="text-sm font-medium wrap-anywhere underline-offset-4 group-hover:underline">
                      {device.name}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <DeviceConnectionStatus
                        online={device.online}
                        size="sm"
                      />
                      <span className="wrap-anywhere">
                        {devicePlatformLabel(device.platform)}
                      </span>
                      {device.online &&
                      device.mcpSummary &&
                      device.mcpSummary.total > 0 ? (
                        <span className="font-mono tabular-nums">
                          {device.mcpSummary.enabled === device.mcpSummary.total
                            ? `${device.mcpSummary.total} ${device.mcpSummary.total === 1 ? "MCP" : "MCPs"}`
                            : `${device.mcpSummary.enabled} of ${device.mcpSummary.total} MCPs`}
                        </span>
                      ) : null}
                      {device.online &&
                      device.skillSummary &&
                      device.skillSummary.total > 0 ? (
                        <span className="font-mono tabular-nums">
                          {device.skillSummary.enabled ===
                          device.skillSummary.total
                            ? `${device.skillSummary.total} ${device.skillSummary.total === 1 ? "skill" : "skills"}`
                            : `${device.skillSummary.enabled} of ${device.skillSummary.total} skills`}
                        </span>
                      ) : null}
                      {!device.online && (
                        <time dateTime={device.createdAt}>
                          Paired {formatDateTime(device.createdAt)}
                        </time>
                      )}
                    </span>
                  </span>
                </Link>
                <AlertDialog
                  open={selectedDevice?.id === device.id}
                  onOpenChange={(open, details) => {
                    if (revoking) {
                      details.cancel()
                      return
                    }
                    setSelectedDevice(open ? device : null)
                    setRevokeError("")
                  }}
                >
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="ghost"
                        className="text-muted-foreground"
                      />
                    }
                    aria-label={`Revoke ${device.name}`}
                    disabled={refreshing || revoking}
                  >
                    Revoke
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Revoke this device?</AlertDialogTitle>
                      <AlertDialogDescription className="wrap-anywhere">
                        {device.name} will lose access to your account. This
                        cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    {revokeError ? (
                      <Alert variant="destructive">
                        <AlertDescription>{revokeError}</AlertDescription>
                      </Alert>
                    ) : null}
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={revoking}>
                        Cancel
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={revoking}
                        onClick={(event) => {
                          event.preventDefault()
                          void revoke()
                        }}
                      >
                        {revoking ? (
                          <Spinner
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                        ) : null}
                        {revoking ? "Revoking…" : "Revoke device"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            ))}
        </ul>
      )}
    </section>
  )
}
