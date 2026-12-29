import { AppWindowIcon, ChevronDownIcon } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { z } from "zod"

import { ConnectApp } from "@/components/connect-app"
import {
  CopyButton,
  ErrorAlert,
  PageHeader,
  RefreshButton,
} from "@/components/page-chrome"
import { Empty, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, request } from "@/lib/api"
import { formatDate } from "@/lib/format"

const authorizedApps = z.array(
  z.object({
    id: z.string().min(1),
    clientId: z.string().min(1),
    createdAt: z.iso.datetime({ offset: true }).nullish(),
  })
)
type AuthorizedApps = z.infer<typeof authorizedApps>

const publicClient = z.object({
  client_id: z.string().min(1),
  client_name: z
    .string()
    .nullish()
    .transform((name) =>
      name
        ?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
        .trim()
        .slice(0, 120)
    ),
})

async function loadClientNames(apps: AuthorizedApps, signal?: AbortSignal) {
  const ids = [...new Set(apps.map((app) => app.clientId))]
  const names = new Map<string, string>()
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (cursor < ids.length && !signal?.aborted) {
      const id = ids[cursor++]
      try {
        const client = await request(
          `/api/auth/oauth2/public-client?${new URLSearchParams({ client_id: id })}`,
          publicClient,
          { signal }
        )
        if (client.client_id === id && client.client_name) {
          names.set(id, client.client_name)
        }
      } catch {
        continue
      }
    }
  })
  await Promise.all(workers)
  return names
}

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
  const appsQuery = useQuery({
    queryKey: ["authorized-apps", ownerId],
    queryFn: async ({ signal }) => {
      const apps = await request(
        "/api/auth/oauth2/get-consents",
        authorizedApps,
        { signal }
      )
      return { apps, clientNames: await loadClientNames(apps, signal) }
    },
    retry: false,
    meta: { requiresSession: true, ownerId },
  })
  const apps = appsQuery.data?.apps
  const clientNames = appsQuery.data?.clientNames ?? new Map<string, string>()
  const pending = appsQuery.isPending || appsQuery.isFetching
  const error = appsQuery.error ? errorMessage(appsQuery.error) : ""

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
          onClick={() => void appsQuery.refetch()}
        />
      </div>
      {error && (
        <ErrorAlert
          message={error}
          onRetry={() => void appsQuery.refetch()}
          retryDisabled={pending}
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
            const name = clientNames.get(app.clientId)
            return (
              <li key={app.id}>
                <details className="group">
                  <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 rounded-sm py-3 text-foreground">
                    <AppWindowIcon
                      aria-hidden="true"
                      className="size-5 text-muted-foreground"
                    />
                    <span className="flex min-w-0 flex-col gap-1">
                      <bdi className="font-medium wrap-anywhere">
                        {name ?? "Unnamed app"}
                      </bdi>
                      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        {name && <span>Unverified name</span>}
                        {app.createdAt && (
                          <time dateTime={app.createdAt}>
                            Authorized {formatDate(app.createdAt)}
                          </time>
                        )}
                      </span>
                    </span>
                    <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground group-hover:text-foreground">
                      Client ID
                      <ChevronDownIcon
                        aria-hidden="true"
                        className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
                      />
                    </span>
                  </summary>
                  <div className="flex flex-col items-start gap-2 pb-3 pl-8">
                    <p className="font-mono text-xs wrap-anywhere">
                      {app.clientId}
                    </p>
                    <CopyButton
                      value={app.clientId}
                      label="Copy ID"
                      fallbackLabel="Client ID to copy"
                      size="sm"
                    />
                  </div>
                </details>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
