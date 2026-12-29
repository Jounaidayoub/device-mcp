import { Link } from "@tanstack/react-router"
import {
  CheckIcon,
  CircleCheckIcon,
  PlusIcon,
  TerminalIcon,
} from "lucide-react"
import { useEffect, useId, useRef, useState, type RefObject } from "react"

import { GatewayBridgeBanner } from "@/components/artwork"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  requireSession,
  signInForCurrentPage,
} from "@/lib/api"
import {
  deviceCode,
  pairingCode,
  successResponse,
  type DeviceCode,
} from "@/lib/schemas"

async function checkCode(code: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ user_code: code })
  const result = await request(`/api/auth/device?${query}`, deviceCode, {
    signal,
  })
  if (result.status !== "pending") {
    throw new Error(
      `This code was already ${result.status}. Run the CLI again for a new code.`
    )
  }
  return result
}

function PairForm({
  initialCode = "",
  onPairing,
  onPaired,
  focusFrom,
  trigger,
}: {
  initialCode?: string
  onPairing?: (pending: boolean) => void
  onPaired?: () => void
  focusFrom?: RefObject<HTMLElement | null>
  trigger?: RefObject<HTMLElement | null>
}) {
  const codeId = useId()
  const statusRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState(initialCode)
  const [sessionReady, setSessionReady] = useState(false)
  const [verified, setVerified] = useState<DeviceCode | null>(null)
  const [pending, setPending] = useState<"session" | "verify" | "pair" | null>(
    "session"
  )
  const [error, setError] = useState("")
  const [paired, setPaired] = useState(false)
  const disabled = !sessionReady || pending !== null

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    requireSession(signal, initialCode ? undefined : "/device")
      .then(async (authenticated) => {
        if (!authenticated || signal.aborted) return
        setSessionReady(true)
        if (!initialCode) return
        setPending("verify")
        const result = await checkCode(initialCode, signal)
        if (!signal.aborted) setVerified(result)
      })
      .catch((cause) => {
        if (!signal.aborted) setError(errorMessage(cause))
      })
      .finally(() => {
        if (!signal.aborted) setPending(null)
      })
    return () => controller.abort()
  }, [initialCode])

  useEffect(() => {
    if (paired) statusRef.current?.focus()
    else if (verified && !pending) confirmRef.current?.focus()
  }, [paired, pending, verified])

  useEffect(() => {
    if (
      sessionReady &&
      !pending &&
      (document.activeElement === focusFrom?.current ||
        document.activeElement === trigger?.current)
    ) {
      inputRef.current?.focus()
    }
  }, [focusFrom, pending, sessionReady, trigger])

  async function verify() {
    const parsed = pairingCode.safeParse(code)
    if (!parsed.success || disabled || verified) return
    setPending("verify")
    setError("")
    try {
      setVerified(await checkCode(parsed.data))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  async function pair() {
    const userCode = verified?.user_code
    if (!userCode || disabled || userCode !== code.trim()) return
    setPending("pair")
    onPairing?.(true)
    setError("")
    try {
      await request("/api/auth/device/approve", successResponse, {
        method: "POST",
        body: JSON.stringify({ userCode }),
      })
      setPaired(true)
      onPaired?.()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage(
          `/device?${new URLSearchParams({ user_code: userCode })}`
        )
        return
      }
      setError(errorMessage(cause))
    } finally {
      setPending(null)
      onPairing?.(false)
    }
  }

  return (
    <>
      {paired ? (
        <Alert role="status" tabIndex={-1} ref={statusRef}>
          <CircleCheckIcon aria-hidden="true" />
          <AlertTitle>Code approved</AlertTitle>
          <AlertDescription>
            Return to your terminal to finish connecting.
            {onPaired && " Then refresh Devices to see it in the list."}
          </AlertDescription>
        </Alert>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void verify()
          }}
        >
          <FieldGroup>
            {pending === "session" && (
              <p
                className="flex items-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner aria-hidden="true" />
                Checking your session…
              </p>
            )}
            <Field
              data-disabled={disabled || undefined}
              data-invalid={
                Boolean(error && sessionReady && !verified) || undefined
              }
            >
              <FieldLabel htmlFor={codeId}>Code from your terminal</FieldLabel>
              <Input
                ref={inputRef}
                id={codeId}
                name="user_code"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                required
                value={code}
                disabled={disabled}
                aria-invalid={
                  Boolean(error && sessionReady && !verified) || undefined
                }
                onChange={(event) => {
                  setCode(event.target.value)
                  setVerified(null)
                  setError("")
                }}
              />
            </Field>
            {verified && (
              <Alert role="status">
                <AlertDescription>
                  Code verified. Confirm it matches the one in your terminal.
                </AlertDescription>
              </Alert>
            )}
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Field>
              {!sessionReady && error ? (
                <Button
                  type="button"
                  size="lg"
                  onClick={() => location.reload()}
                >
                  Try again
                </Button>
              ) : verified ? (
                <Button
                  ref={confirmRef}
                  type="button"
                  size="lg"
                  disabled={disabled}
                  onClick={() => void pair()}
                >
                  {pending === "pair" ? (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  ) : (
                    <CheckIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  {pending === "pair" ? "Pairing…" : "Pair device"}
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="lg"
                  disabled={disabled || !code.trim()}
                >
                  {pending === "verify" && (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  )}
                  {pending === "verify" ? "Checking code…" : "Check code"}
                </Button>
              )}
            </Field>
          </FieldGroup>
        </form>
      )}
    </>
  )
}

export function PairPage({ initialCode }: { initialCode: string }) {
  return (
    <Card frame="inset" className="w-full overflow-hidden pt-0">
      <div className="pt-3">
        <GatewayBridgeBanner variant="pair" />
      </div>
      <CardHeader>
        <CardTitle>
          <h1 className="workspace-title">Pair a device</h1>
        </CardTitle>
        <CardDescription>
          Run <code>device-mcp connect</code> on the device, then enter its
          code.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <PairForm initialCode={initialCode} />
      </CardContent>
      <CardFooter>
        <Link to="/dashboard" className="text-link text-sm">
          Back to devices
        </Link>
      </CardFooter>
    </Card>
  )
}

export function PairDialog({ onPaired }: { onPaired: () => void }) {
  const [pairing, setPairing] = useState(false)
  const approved = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <Dialog
      onOpenChange={(open, details) => {
        if (!open && pairing) details.cancel()
      }}
      onOpenChangeComplete={(open) => {
        if (!open && approved.current) {
          approved.current = false
          onPaired()
        }
      }}
    >
      <DialogTrigger render={<Button ref={trigger} size="lg" />}>
        <PlusIcon data-icon="inline-start" aria-hidden="true" />
        Pair a device
      </DialogTrigger>
      <DialogContent initialFocus={title} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Pair a device
          </DialogTitle>
          <DialogDescription>
            Run this command on the device, then enter its code.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 rounded-md border bg-control px-3 py-2">
          <TerminalIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <code className="wrap-anywhere">device-mcp connect</code>
        </div>
        <PairForm
          onPaired={() => {
            approved.current = true
          }}
          onPairing={setPairing}
          focusFrom={title}
          trigger={trigger}
        />
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={pairing} />}>
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
