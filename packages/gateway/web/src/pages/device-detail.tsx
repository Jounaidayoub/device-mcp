import { ArrowLeftIcon, ArrowRightIcon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { deviceList, type Device } from "@/lib/schemas"

type DeviceDetailPageProps = {
  id: string
}

export function DeviceDetailPage({ id }: DeviceDetailPageProps) {
  const [device, setDevice] = useState<Device | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState("")
  const busy = useRef(false)

  const loadDevice = useCallback(
    (signal?: AbortSignal) =>
      request("/devices", deviceList, { signal })
        .then((devices) => {
          if (!signal?.aborted) {
            setDevice(devices.find((candidate) => candidate.id === id) ?? null)
          }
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
    [id]
  )

  useEffect(() => {
    const controller = new AbortController()
    void loadDevice(controller.signal)
    return () => controller.abort()
  }, [loadDevice])

  async function refresh() {
    if (busy.current || loading) return
    busy.current = true
    setError("")
    setRefreshing(true)
    try {
      await loadDevice()
    } finally {
      setRefreshing(false)
      busy.current = false
    }
  }

  const activityQuery = new URLSearchParams({
    view: "activity",
    deviceId: id,
  })

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2">
          <a
            href="/dashboard"
            className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden="true" />
            Back to devices
          </a>
          <h1 className="workspace-title wrap-anywhere">
            {device?.name ?? "Device details"}
          </h1>
        </div>
        <Button
          type="button"
          variant="outline"
          size="lg"
          onClick={() => void refresh()}
          disabled={loading || refreshing}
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
            <span>{error}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3">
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
        </div>
      ) : error ? null : !device ? (
        <Card>
          <CardHeader>
            <CardTitle>Device not found</CardTitle>
            <CardDescription>
              This device may have been removed or may no longer be available.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <a
              href="/dashboard"
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Return to devices
            </a>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Device information</CardTitle>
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
                    {new Date(device.createdAt).toLocaleString()}
                  </time>
                </dd>
              </div>
            </dl>
            <div className="mt-6 border-t pt-6">
              <a
                href={`/dashboard?${activityQuery.toString()}`}
                className={buttonVariants({ size: "lg" })}
              >
                View activity
                <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
              </a>
            </div>
          </CardContent>
        </Card>
      )}
    </section>
  )
}
