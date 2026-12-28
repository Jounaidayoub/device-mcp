import { useEffect, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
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

const initialCode =
  new URLSearchParams(window.location.search).get("user_code")?.trim() ?? ""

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

export function PairPage() {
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
    requireSession(signal)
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
  }, [])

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
    setError("")
    try {
      await request("/api/auth/device/approve", successResponse, {
        method: "POST",
        body: JSON.stringify({ userCode }),
      })
      setPaired(true)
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
    }
  }

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>
          <h1 className="text-2xl font-semibold tracking-tight">
            Pair a device
          </h1>
        </CardTitle>
        <CardDescription>
          Run <code>device-mcp connect</code> on the device you want to connect.
          Keep the terminal open while you pair it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {paired ? (
          <Alert role="status">
            <AlertDescription>
              Code approved. Return to your CLI to finish connecting.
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
                <FieldLabel htmlFor="user-code">Code from your CLI</FieldLabel>
                <Input
                  id="user-code"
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
                    {verified.client_id ? (
                      <>
                        Code verified for{" "}
                        <strong className="wrap-anywhere">
                          {verified.client_id}
                        </strong>
                        .
                      </>
                    ) : (
                      "Code verified."
                    )}{" "}
                    Pair only if this matches the code you see in your CLI.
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
                    type="button"
                    size="lg"
                    disabled={disabled}
                    onClick={() => void pair()}
                  >
                    {pending === "pair" && (
                      <Spinner data-icon="inline-start" aria-hidden="true" />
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
      </CardContent>
      <CardFooter>
        <a href="/dashboard" className="text-sm underline underline-offset-4">
          Back to devices
        </a>
      </CardFooter>
    </Card>
  )
}
