import {
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import claudeLogo from "@/assets/models-dev/anthropic.svg?no-inline"
import geminiLogo from "@/assets/models-dev/gemini.svg?no-inline"
import googleLogo from "@/assets/models-dev/google.svg?no-inline"
import openAiLogo from "@/assets/models-dev/openai.svg?no-inline"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"

const reportedNameLogos = new Map([
  ["chatgpt", openAiLogo],
  ["claude", claudeLogo],
  ["gemini", geminiLogo],
  ["google", googleLogo],
])

const authorizationDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
})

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
          const names = await loadClientNames(list, signal)
          if (!signal?.aborted) {
            setClientNames(names)
            setApps(list)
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
        <ul aria-label="Authorized apps" className="divide-y divide-border/70">
          {apps.map((app) => {
            const name = clientNames.get(app.clientId)
            const logo = name && reportedNameLogos.get(name.toLowerCase())
            const result = copy?.id === app.clientId ? copy : null
            return (
              <li key={app.id}>
                <details className="group">
                  <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 rounded-sm py-3 text-foreground">
                    {logo ? (
                      <span
                        aria-hidden="true"
                        className="size-5 bg-current mask-contain mask-center mask-no-repeat"
                        style={{ maskImage: `url("${logo}")` }}
                      />
                    ) : (
                      <AppWindowIcon
                        aria-hidden="true"
                        className="size-5 text-muted-foreground"
                      />
                    )}
                    <span className="flex min-w-0 flex-col gap-1">
                      <bdi className="font-medium wrap-anywhere">
                        {name ?? "Unnamed app"}
                      </bdi>
                      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        {name && <span>Unverified name</span>}
                        {app.createdAt && (
                          <time dateTime={app.createdAt}>
                            Authorized{" "}
                            {authorizationDate.format(new Date(app.createdAt))}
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
                  <div className="flex flex-col gap-2 pb-3 pl-8">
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
                        <CopyIcon data-icon="inline-start" aria-hidden="true" />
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
      <p className="sr-only" role="status">
        {copy && (copy.ok ? "Client ID copied." : "Select and copy the ID.")}
      </p>
    </section>
  )
}
