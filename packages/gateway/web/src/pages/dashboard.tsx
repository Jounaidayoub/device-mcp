import { MonitorIcon, RefreshCwIcon } from "lucide-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"

import {
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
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
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Empty,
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
import { dashboardSessionQuery } from "@/lib/query-client"
import { emptyResponse, type Device } from "@/lib/schemas"
import { cn } from "@/lib/utils"
import { PairDialog } from "@/pages/pair"

const pairedDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

export function DashboardPage({ ownerId }: { ownerId: string }) {
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null)
  const [revokeError, setRevokeError] = useState("")
  const refreshButton = useRef<HTMLButtonElement>(null)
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
  } = useQuery(query)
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
      requestAnimationFrame(() => refreshButton.current?.focus())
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
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="workspace-title">Devices</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="lg"
            ref={refreshButton}
            onClick={() => void refresh()}
            disabled={loading || refreshing || revoking}
          >
            {refreshing ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            )}
            {refreshing ? "Refreshing…" : "Refresh"}
          </Button>
          <PairDialog
            onPaired={() => {
              if (currentOwnerId.current === ownerId) {
                void queryClient.invalidateQueries({ queryKey: query.queryKey })
              }
            }}
          />
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
              disabled={refreshing || revoking}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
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
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <MonitorIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>No paired devices</EmptyTitle>
                  <EmptyDescription>
                    Choose <strong>Pair a device</strong> to connect your first
                    device.
                  </EmptyDescription>
                </EmptyHeader>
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
                  "flex min-w-0 items-center gap-2 px-3 py-1.5 sm:px-4",
                  device.online && "bg-action/45"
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
                      {device.online ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-success">
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-current"
                          />
                          Online
                        </span>
                      ) : (
                        <span className="sr-only">Offline</span>
                      )}
                      <span className="wrap-anywhere">
                        {devicePlatformLabel(device.platform)}
                      </span>
                      {!device.online && (
                        <time dateTime={device.createdAt}>
                          Paired {pairedDate.format(new Date(device.createdAt))}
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
                  <AlertDialogContent className="w-[calc(100%_-_2rem)]">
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
