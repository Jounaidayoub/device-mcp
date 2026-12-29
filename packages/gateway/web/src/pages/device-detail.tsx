import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"

import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import { ErrorAlert, PageHeader, RefreshButton } from "@/components/page-chrome"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage } from "@/lib/api"
import { devicesQuery } from "@/lib/devices-query"
import { formatDateTime } from "@/lib/format"

type DeviceDetailPageProps = {
  id: string
  ownerId: string
}

export function DeviceDetailPage({ id, ownerId }: DeviceDetailPageProps) {
  const {
    data: devices,
    error: queryError,
    isPending,
    isFetching,
    refetch,
  } = useQuery(devicesQuery(ownerId))
  const device = devices?.find((candidate) => candidate.id === id)
  const loading = isPending
  const refreshing = isFetching && !isPending
  const error = queryError ? errorMessage(queryError) : ""

  function refresh() {
    if (loading || refreshing) return
    void refetch()
  }

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        art="device"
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
        <Card frame="inset">
          <CardHeader>
            <CardTitle>Device not found</CardTitle>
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
        <Card frame="inset">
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
      )}
    </section>
  )
}
