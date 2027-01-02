import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AppWindowIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"

import { ConnectApp } from "@/components/connect-app"
import {
  ClientIdDisclosure,
  ErrorAlert,
  PageHeader,
  RefreshButton,
} from "@/components/page-chrome"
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
import { Empty, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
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
          <h2 id="authorized-apps" className="font-heading text-lg font-medium">
            Authorized apps
          </h2>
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
        <div>
          <p className="sr-only" role="status">
            Loading authorizations…
          </p>
          <div aria-hidden="true">
            <ul className="divide-y divide-border/70">
              {Array.from({ length: 3 }, (_, index) => (
                <li
                  key={index}
                  className="grid min-h-16 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 py-3"
                >
                  <Skeleton className="size-5" />
                  <div className="flex min-w-0 flex-col gap-2">
                    <Skeleton className="h-4 w-40 max-w-full" />
                    <Skeleton className="h-3 w-28 max-w-full" />
                  </div>
                  <Skeleton className="h-4 w-16" />
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {apps?.length === 0 && (
        <Empty className="items-start rounded-lg border p-3">
          <EmptyTitle>No authorized apps yet</EmptyTitle>
        </Empty>
      )}
      {!!apps?.length && (
        <ul
          aria-labelledby="authorized-apps"
          className="divide-y divide-border/70"
        >
          {apps.map((app) => {
            const name = clientNames[app.clientId]
            const logo = clientLogoForName(name)
            const displayName = name ?? "Unnamed app"
            return (
              <li
                key={app.id}
                className="flex min-w-0 items-start justify-between gap-3 py-3"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {logo ? (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 size-5 shrink-0 bg-current text-muted-foreground mask-contain mask-center mask-no-repeat"
                      style={{ maskImage: `url("${logo}")` }}
                    />
                  ) : (
                    <AppWindowIcon
                      aria-hidden="true"
                      className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                    />
                  )}
                  <div className="flex min-w-0 flex-col gap-1">
                    <bdi className="font-medium wrap-anywhere">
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
                <AlertDialog
                  open={selectedApp?.id === app.id}
                  onOpenChange={(open, details) => {
                    if (revoking) {
                      details.cancel()
                      return
                    }
                    setSelectedApp(open ? app : null)
                    setRevokeError("")
                  }}
                >
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="ghost"
                        className="shrink-0 text-muted-foreground"
                      />
                    }
                    aria-label={`Revoke ${displayName}`}
                    disabled={pending || revoking}
                  >
                    Revoke
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Revoke this app?</AlertDialogTitle>
                      <AlertDialogDescription className="wrap-anywhere">
                        Revoking removes the stored authorization for{" "}
                        <bdi>{displayName}</bdi>. It will need to ask for your
                        approval again next time it connects.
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
                          revoke()
                        }}
                      >
                        {revoking ? (
                          <Spinner
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                        ) : null}
                        {revoking ? "Revoking…" : "Revoke app"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
