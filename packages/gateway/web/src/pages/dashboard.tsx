import { MonitorIcon, PlusIcon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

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
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { deviceList, emptyResponse, type Device } from "@/lib/schemas"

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
        <div className="flex flex-col gap-2">
          <h1 className="workspace-title">Devices</h1>
          <p className="text-sm text-muted-foreground">
            Check connection status, pair a device, or revoke its access.
          </p>
        </div>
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
          <a href="/device" className={buttonVariants({ size: "lg" })}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            Pair a device
          </a>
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

      <Card frame="inset">
        <CardHeader>
          <CardTitle>
            <h2>Paired devices</h2>
          </CardTitle>
          <CardDescription>Status reflects the last refresh.</CardDescription>
        </CardHeader>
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
          ) : devices.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MonitorIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No paired devices</EmptyTitle>
                <EmptyDescription>
                  Run <code>device-mcp connect</code> on the device you want to
                  connect, then enter the code it shows.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="divide-y">
              {devices.map((device) => (
                <li
                  key={device.id}
                  className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="font-medium wrap-anywhere">
                      <a
                        className="underline decoration-muted-foreground/60 underline-offset-4 hover:text-primary hover:decoration-current"
                        href={`/dashboard?${new URLSearchParams({ device: device.id })}`}
                      >
                        {device.name}
                      </a>
                    </h3>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground">
                      <span>{device.platform}</span>
                      <span>
                        · Added{" "}
                        <time dateTime={device.createdAt}>
                          {new Date(device.createdAt).toLocaleString()}
                        </time>
                      </span>
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-3 sm:justify-end">
                    <Badge variant={device.online ? "success" : "outline"}>
                      {device.online ? "Online" : "Offline"}
                    </Badge>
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
                        render={<Button variant="outline" />}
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
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
