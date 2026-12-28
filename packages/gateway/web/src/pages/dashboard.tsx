import { ChevronRightIcon, MonitorIcon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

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
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { deviceList, emptyResponse, type Device } from "@/lib/schemas"
import { cn } from "@/lib/utils"
import { PairDialog } from "@/pages/pair"

const pairedDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

export function DashboardPage() {
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState("")
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState("")
  const busy = useRef(false)
  const refreshButton = useRef<HTMLButtonElement>(null)

  const loadDevices = useCallback(
    (signal?: AbortSignal) =>
      request("/devices", deviceList, { signal })
        .then((list) => {
          if (!signal?.aborted) setDevices(list)
        })
        .catch((cause) => {
          if (signal?.aborted) return
          if (cause instanceof ApiError && cause.status === 401) {
            signInForCurrentPage()
            return
          }
          setError(errorMessage(cause))
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false)
        }),
    []
  )

  useEffect(() => {
    const controller = new AbortController()
    void loadDevices(controller.signal)
    return () => controller.abort()
  }, [loadDevices])

  async function refresh() {
    if (busy.current || loading) return
    busy.current = true
    setRefreshing(true)
    setError("")
    try {
      await loadDevices()
    } finally {
      setRefreshing(false)
      busy.current = false
    }
  }

  async function revoke() {
    if (!selectedDevice || busy.current) return
    busy.current = true
    setRevoking(true)
    setRevokeError("")
    try {
      await request(
        `/devices/${encodeURIComponent(selectedDevice.id)}`,
        emptyResponse,
        {
          method: "DELETE",
        }
      )
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage()
        return
      }
      if (!(cause instanceof ApiError && cause.status === 404)) {
        setRevokeError(errorMessage(cause))
        return
      }
    } finally {
      setRevoking(false)
      busy.current = false
    }
    setDevices(
      (current) =>
        current?.filter((device) => device.id !== selectedDevice.id) ?? null
    )
    setSelectedDevice(null)
    requestAnimationFrame(() => refreshButton.current?.focus())
  }

  const groups = [
    {
      label: "Online",
      devices: devices?.filter((device) => device.online) ?? [],
      online: true,
    },
    {
      label: "Offline",
      devices: devices?.filter((device) => !device.online) ?? [],
      online: false,
    },
  ]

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
          <PairDialog onPaired={() => void refresh()} />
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

      {loading || !devices?.length ? (
        <Card frame="inset">
          <CardContent>
            {loading ? (
              <div
                className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner aria-hidden="true" />
                Loading devices…
              </div>
            ) : !devices ? (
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
        <div className="flex flex-col gap-7">
          {groups
            .filter((group) => group.online || group.devices.length)
            .map((group) => (
              <section
                key={group.label}
                aria-labelledby={`devices-${group.label}`}
                className="flex flex-col gap-3"
              >
                <h2
                  id={`devices-${group.label}`}
                  className={cn(
                    "flex items-center gap-2 text-sm font-semibold",
                    group.online && group.devices.length > 0
                      ? "text-success"
                      : "text-muted-foreground"
                  )}
                >
                  {group.online && group.devices.length > 0 && (
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full bg-success"
                    />
                  )}
                  {group.devices.length ? group.label : "No devices online"}
                  {group.devices.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">
                      {group.devices.length}
                    </span>
                  )}
                </h2>
                {group.devices.length ? (
                  <ul
                    className={cn(
                      "min-w-0",
                      group.online
                        ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-3"
                        : "divide-y divide-border/70"
                    )}
                  >
                    {group.devices.map((device) => (
                      <li
                        key={device.id}
                        className={cn(
                          "flex min-w-0 items-center justify-between gap-2 px-3 sm:px-4",
                          group.online ? "rounded-lg bg-action py-3" : "py-1.5"
                        )}
                      >
                        <a
                          className="group flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md"
                          href={`/dashboard?${new URLSearchParams({ device: device.id })}`}
                        >
                          <span
                            className={cn(
                              "grid shrink-0 place-items-center",
                              group.online
                                ? "size-10 rounded-md bg-control text-success"
                                : "size-8 text-muted-foreground"
                            )}
                          >
                            <DevicePlatformIcon platform={device.platform} />
                          </span>
                          <span className="flex min-w-0 flex-col gap-1">
                            <span
                              className={cn(
                                "wrap-anywhere underline-offset-4 group-hover:underline",
                                group.online
                                  ? "text-base font-semibold"
                                  : "text-sm font-medium"
                              )}
                            >
                              {device.name}
                            </span>
                            <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              <span className="wrap-anywhere">
                                {devicePlatformLabel(device.platform)}
                              </span>
                              {!group.online && (
                                <time dateTime={device.createdAt}>
                                  Paired{" "}
                                  {pairedDate.format(
                                    new Date(device.createdAt)
                                  )}
                                </time>
                              )}
                            </span>
                          </span>
                          {group.online && (
                            <ChevronRightIcon
                              aria-hidden="true"
                              className="size-4 shrink-0 text-success"
                            />
                          )}
                        </a>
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
                              <AlertDialogTitle>
                                Revoke this device?
                              </AlertDialogTitle>
                              <AlertDialogDescription className="wrap-anywhere">
                                {device.name} will lose access to your account.
                                This cannot be undone.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            {revokeError ? (
                              <Alert variant="destructive">
                                <AlertDescription>
                                  {revokeError}
                                </AlertDescription>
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
                ) : null}
              </section>
            ))}
        </div>
      )}
    </section>
  )
}
