import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AppWindowIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"

import { EmptyStateArt } from "@/components/artwork"
import { ConnectApp } from "@/components/connect-app"
import {
  ClientIdDisclosure,
  ClientLogo,
  ConfirmRevokeDialog,
  ErrorAlert,
  PageHeader,
  RefreshButton,
} from "@/components/page-chrome"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Empty,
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
import { clientLogoForName, useClientNames } from "@/lib/clients"
import { formatDate } from "@/lib/format"
import { dashboardSessionQuery } from "@/lib/query-client"
import { emptyResponse } from "@/lib/schemas"

const authorizedApps = z.array(
  z.object({
    id: z.string().min(1),
    clientId: z.string().min(1),
    createdAt: z.iso.datetime({ offset: true }).nullish(),
  })
)
type AuthorizedApp = z.infer<typeof authorizedApps>[number]

export function ClientsPage({ ownerId }: { ownerId: string }) {
  return (
    <section className="flex flex-col gap-6">
      <PageHeader title="Apps" />
      <ConnectApp />
      <AuthorizedAppsSection ownerId={ownerId} />
    </section>
  )
}

function AuthorizedAppsSection({ ownerId }: { ownerId: string }) {
  const [selectedApp, setSelectedApp] = useState<AuthorizedApp | null>(null)
  const [revokeError, setRevokeError] = useState("")
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const queryClient = useQueryClient()
  const appsQuery = useQuery({
    queryKey: ["authorized-apps", ownerId],
    queryFn: ({ signal }) =>
      request("/api/auth/oauth2/get-consents", authorizedApps, { signal }),
    retry: false,
    meta: { requiresSession: true, ownerId },
  })
  const apps = appsQuery.data
  const clientIds = apps?.map((app) => app.clientId) ?? []
  const clientNamesQuery = useClientNames(ownerId, clientIds)
  const clientNames = clientNamesQuery.data ?? {}

  const revokeMutation = useMutation({
    mutationFn: async ({
      app,
      mutationOwnerId,
    }: {
      app: AuthorizedApp
      mutationOwnerId: string
    }) => {
      await queryClient.cancelQueries({
        queryKey: ["authorized-apps", mutationOwnerId],
      })
      try {
        await request("/api/auth/oauth2/delete-consent", emptyResponse, {
          method: "POST",
          body: JSON.stringify({ id: app.id }),
        })
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.status === 404)) throw cause
      }
      return { appId: app.id, mutationOwnerId }
    },
    onSuccess: ({ appId, mutationOwnerId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      queryClient.setQueryData<AuthorizedApp[]>(
        ["authorized-apps", mutationOwnerId],
        (current) => current?.filter((app) => app.id !== appId)
      )
      if (mountedRef.current) {
        setSelectedApp(null)
      }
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
      setRevokeError(errorMessage(cause))
    },
    onSettled: (_data, _error, { mutationOwnerId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id ===
        mutationOwnerId
      ) {
        void queryClient.invalidateQueries({
          queryKey: ["authorized-apps", mutationOwnerId],
        })
      }
    },
  })

  const revoking = revokeMutation.isPending
  const pending = appsQuery.isPending || appsQuery.isFetching
  const error = appsQuery.error ? errorMessage(appsQuery.error) : ""

  function revoke() {
    if (!selectedApp || revoking) return
    setRevokeError("")
    revokeMutation.mutate({ app: selectedApp, mutationOwnerId: ownerId })
  }

  return (
    <section aria-labelledby="authorized-apps" className="flex flex-col gap-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="authorized-apps"
              className="font-heading text-lg font-semibold tracking-tight text-foreground"
            >
              Authorized apps
            </h2>
            {apps?.length ? (
              <Badge variant="secondary" className="font-mono tabular-nums">
                {apps.length}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            Access history, not live connection status.
          </p>
        </div>
        <RefreshButton
          pending={pending}
          disabled={revoking}
          onClick={() => void appsQuery.refetch()}
        />
      </div>
      {error && (
        <ErrorAlert
          message={error}
          onRetry={() => void appsQuery.refetch()}
          retryDisabled={pending || revoking}
        />
      )}
      {pending && !apps && (
        <Card className="gap-0 p-0">
          <p className="sr-only" role="status">
            Loading authorizations…
          </p>
          <ul aria-hidden="true" className="divide-y divide-border">
            {Array.from({ length: 3 }, (_, index) => (
              <li
                key={index}
                className="grid min-h-16 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3.5 sm:px-5"
              >
                <Skeleton className="size-5" />
                <div className="flex min-w-0 flex-col gap-2">
                  <Skeleton className="h-4 w-40 max-w-full" />
                  <Skeleton className="h-3 w-28 max-w-full" />
                </div>
                <Skeleton className="h-7 w-16" />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {apps?.length === 0 && (
        <Card>
          <Empty>
            <EmptyHeader>
              <EmptyStateArt variant="clients" />
              <EmptyTitle>No authorized apps yet</EmptyTitle>
              <EmptyDescription>
                Apps you authorize with OAuth will appear here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Card>
      )}
      {!!apps?.length && (
        <Card className="gap-0 p-0">
          <ul aria-labelledby="authorized-apps" className="divide-y divide-border">
            {apps.map((app) => {
              const name = clientNames[app.clientId]
              const logo = clientLogoForName(name)
              const displayName = name ?? "Unnamed app"
              return (
                <li
                  key={app.id}
                  className="flex min-w-0 items-start justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    {logo ? (
                      <ClientLogo
                        src={logo}
                        className="mt-0.5 size-5 text-muted-foreground"
                      />
                    ) : (
                      <AppWindowIcon
                        aria-hidden="true"
                        className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-1">
                      <bdi className="text-sm font-medium text-foreground wrap-anywhere">
                        {displayName}
                      </bdi>
                      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        {name && <span>Unverified name</span>}
                        {app.createdAt && (
                          <time dateTime={app.createdAt}>
                            Authorized {formatDate(app.createdAt)}
                          </time>
                        )}
                      </span>
                      <ClientIdDisclosure clientId={app.clientId} />
                    </div>
                  </div>
                  <ConfirmRevokeDialog
                    open={selectedApp?.id === app.id}
                    onOpenChange={(open) => {
                      if (revoking) return
                      setSelectedApp(open ? app : null)
                      setRevokeError("")
                    }}
                    trigger={
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0"
                        aria-label={`Revoke ${displayName}`}
                        disabled={pending || revoking}
                      >
                        Revoke
                      </Button>
                    }
                    title="Revoke this app?"
                    description={
                      <span className="wrap-anywhere">
                        Revoking removes the stored authorization for{" "}
                        <bdi>{displayName}</bdi>. It will need to ask for your
                        approval again next time it connects.
                      </span>
                    }
                    confirmLabel="Revoke app"
                    pendingLabel="Revoking…"
                    pending={revoking}
                    error={revokeError || null}
                    onConfirm={revoke}
                  />
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </section>
  )
}
