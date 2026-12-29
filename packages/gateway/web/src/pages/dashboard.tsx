import { MonitorIcon, RefreshCwIcon } from "lucide-react"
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
import { Skeleton } from "@/components/ui/skeleton"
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
                <a
                  className="group flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md"
                  href={`/dashboard?${new URLSearchParams({ device: device.id })}`}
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
