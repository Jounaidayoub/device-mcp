import claudeLogo from "@lobehub/icons-static-svg/icons/claude-color.svg?no-inline"
import geminiLogo from "@lobehub/icons-static-svg/icons/gemini-color.svg?no-inline"
import googleLogo from "@lobehub/icons-static-svg/icons/google-color.svg?no-inline"
import openAiLogo from "@lobehub/icons-static-svg/icons/openai.svg?no-inline"
import {
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { cn } from "@/lib/utils"

const reportedNameLogos = new Map([
  ["chatgpt", openAiLogo],
  ["claude", claudeLogo],
  ["gemini", geminiLogo],
  ["google", googleLogo],
])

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

export function ClientsPage() {
  const [apps, setApps] = useState<AuthorizedApps | null>(null)
  const [clientNames, setClientNames] = useState(new Map<string, string>())
  const [copy, setCopy] = useState<{ id: string; ok: boolean } | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState("")
  const refreshing = useRef(false)
  const fallbackInput = useRef<HTMLInputElement>(null)

  const loadApps = useCallback(
    (signal?: AbortSignal) =>
      request("/api/auth/oauth2/get-consents", authorizedApps, { signal })
        .then(async (list) => {
          if (signal?.aborted) return
          setApps(list)
          const names = await loadClientNames(list, signal)
          if (!signal?.aborted) {
            setClientNames(names)
          }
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

  async function copyClientId(clientId: string) {
    setCopy(null)
    try {
      await navigator.clipboard.writeText(clientId)
      setCopy({ id: clientId, ok: true })
    } catch {
      setCopy({ id: clientId, ok: false })
      requestAnimationFrame(() => fallbackInput.current?.focus())
    }
  }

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
        <h1 className="workspace-title">Authorized apps</h1>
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
      <Card frame="inset">
        <CardHeader>
          <CardTitle>
            <h2>
              {apps
                ? `${apps.length} ${apps.length === 1 ? "app" : "apps"}`
                : "Apps"}
            </h2>
          </CardTitle>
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
              {apps.map((app) => {
                const name = clientNames.get(app.clientId)
                const logo = name && reportedNameLogos.get(name.toLowerCase())
                const result = copy?.id === app.clientId ? copy : null
                return (
                  <li
                    key={app.id}
                    className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                        {logo ? (
                          <img
                            src={logo}
                            alt=""
                            className={cn(
                              "size-5",
                              logo === openAiLogo && "invert"
                            )}
                          />
                        ) : (
                          <AppWindowIcon aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0 grow">
                        <p className="font-medium wrap-anywhere">
                          <bdi>{name ?? "Unnamed app"}</bdi>
                        </p>
                        {name && (
                          <p className="text-xs text-muted-foreground">
                            Unverified name
                          </p>
                        )}
                        {app.createdAt && (
                          <p className="text-xs text-muted-foreground">
                            Authorized{" "}
                            <time dateTime={app.createdAt}>
                              {new Date(app.createdAt).toLocaleDateString()}
                            </time>
                          </p>
                        )}
                      </div>
                    </div>
                    <details className="group pl-12">
                      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2">
                        <ChevronDownIcon
                          aria-hidden="true"
                          className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
                        />
                        Client ID
                      </summary>
                      <div className="mt-2 flex flex-col gap-2">
                        <p className="font-mono text-xs wrap-anywhere">
                          {app.clientId}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="self-start"
                          onClick={() => void copyClientId(app.clientId)}
                        >
                          {result?.ok ? (
                            <CheckIcon
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                          ) : (
                            <CopyIcon
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                          )}
                          {result?.ok ? "Copied" : "Copy ID"}
                        </Button>
                        {result && !result.ok && (
                          <Input
                            ref={fallbackInput}
                            aria-label="Client ID to copy"
                            readOnly
                            value={app.clientId}
                            onFocus={(event) => event.currentTarget.select()}
                            className="font-mono"
                          />
                        )}
                      </div>
                    </details>
                  </li>
                )
              })}
            </ul>
          )}
          <p
            className="text-sm text-muted-foreground empty:sr-only"
            role="status"
          >
            {copy &&
              (copy.ok ? "Client ID copied." : "Select and copy the ID.")}
          </p>
        </CardContent>
      </Card>
    </section>
  )
}
