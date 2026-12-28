import { RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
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
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"

const authorizedApps = z.array(
  z.object({
    id: z.string().min(1),
    clientId: z.string().min(1),
    createdAt: z.iso.datetime({ offset: true }).nullish(),
  })
)
type AuthorizedApps = z.infer<typeof authorizedApps>

export function ClientsPage() {
  const [apps, setApps] = useState<AuthorizedApps | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState("")
  const refreshing = useRef(false)

  const loadApps = useCallback(
    (signal?: AbortSignal) =>
      request("/api/auth/oauth2/get-consents", authorizedApps, { signal })
        .then((list) => {
          if (!signal?.aborted) setApps(list)
        })
        .catch((cause: unknown) => {
          if (signal?.aborted) return
          if (cause instanceof ApiError && cause.status === 401) {
            signInForCurrentPage()
            return
          }
          setError(errorMessage(cause))
        })
        .finally(() => {
          if (!signal?.aborted) setPending(false)
        }),
    []
  )

  useEffect(() => {
    const controller = new AbortController()
    void loadApps(controller.signal)
    return () => controller.abort()
  }, [loadApps])

  async function refresh() {
    if (pending || refreshing.current) return
    refreshing.current = true
    setPending(true)
    setError("")
    try {
      await loadApps()
    } finally {
      refreshing.current = false
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            Authorized apps
          </h1>
          <p className="text-sm text-muted-foreground">
            OAuth applications you have authorized to access Device MCP.
          </p>
        </div>
        <Button
          variant="outline"
          size="lg"
          disabled={pending}
          onClick={() => void refresh()}
        >
          {pending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
          )}
          {pending ? "Loading…" : "Refresh"}
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Stored authorizations</h2>
          </CardTitle>
          <CardDescription>
            Application IDs are assigned by the OAuth provider.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {pending && !apps && (
            <div
              className="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner aria-hidden="true" />
              Loading authorizations…
            </div>
          )}
          {apps?.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No authorized apps</EmptyTitle>
                <EmptyDescription>
                  Clients you authorize through OAuth will appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {!!apps?.length && (
            <ul className="divide-y">
              {apps.map((app) => (
                <li
                  key={app.id}
                  className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0"
                >
                  <p className="font-mono wrap-anywhere">{app.clientId}</p>
                  {app.createdAt && (
                    <p className="text-muted-foreground">
                      Authorized{" "}
                      <time dateTime={app.createdAt}>
                        {new Date(app.createdAt).toLocaleString()}
                      </time>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
