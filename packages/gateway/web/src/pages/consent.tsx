import { useEffect, useState } from "react"

import { GatewayBridgeBanner } from "@/components/artwork"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldGroup } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { errorMessage, request, requireSession } from "@/lib/api"
import { authRedirect, consentDecision } from "@/lib/schemas"

export function ConsentPage() {
  const [checkingSession, setCheckingSession] = useState(true)
  const [pending, setPending] = useState<"allow" | "deny" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const oauthQuery = location.search.slice(1)
  const disabled = checkingSession || pending !== null

  const missingRequest = !oauthQuery && !checkingSession

  useEffect(() => {
    const controller = new AbortController()
    requireSession(controller.signal)
      .then((authenticated) => {
        if (authenticated && !controller.signal.aborted) {
          setCheckingSession(false)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(error))
          setCheckingSession(false)
        }
      })
    return () => controller.abort()
  }, [])

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !oauthQuery) return
    if (!(event.nativeEvent instanceof SubmitEvent)) return
    const { submitter } = event.nativeEvent
    if (!(submitter instanceof HTMLButtonElement)) return
    const parsed = consentDecision.safeParse(submitter.value)
    if (!parsed.success) return
    const decision = parsed.data === "yes"
    setError(null)
    setStatus(null)
    setPending(decision ? "allow" : "deny")
    try {
      if (!(await requireSession())) return
      const result = await request("/api/auth/oauth2/consent", authRedirect, {
        method: "POST",
        body: JSON.stringify({ oauth_query: oauthQuery, accept: decision }),
      })
      if (result.url) {
        location.assign(result.url.href)
        return
      }
      if (result.redirect) {
        location.reload()
        return
      }
      setStatus(decision ? "Access approved." : "Access denied.")
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(null)
    }
  }

  return (
    <Card frame="inset" className="w-full overflow-hidden pt-0">
      <div className="pt-3">
        <GatewayBridgeBanner variant="consent" />
      </div>
      <CardHeader>
        <CardTitle>
          <h1 className="workspace-title">Authorize access</h1>
        </CardTitle>
        <CardDescription>
          Allow this application to access your Device MCP account?
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit}>
          <FieldGroup>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            {status ? (
              <Alert role="status">
                <AlertDescription>{status}</AlertDescription>
              </Alert>
            ) : null}
            {checkingSession && (
              <p
                className="flex items-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner aria-hidden="true" />
                Checking your session…
              </p>
            )}
            {missingRequest ? (
              <Alert variant="destructive">
                <AlertDescription>
                  There’s no authorization request. Return to the app and
                  reconnect.
                </AlertDescription>
              </Alert>
            ) : (
              <Field
                orientation="responsive"
                data-disabled={disabled || undefined}
              >
                <Button
                  type="submit"
                  size="lg"
                  name="decision"
                  value="yes"
                  disabled={disabled}
                >
                  {pending === "allow" ? (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  ) : null}
                  {pending === "allow" ? "Allowing…" : "Allow"}
                </Button>
                <Button
                  type="submit"
                  size="lg"
                  name="decision"
                  value="no"
                  variant="secondary"
                  disabled={disabled}
                >
                  {pending === "deny" ? (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  ) : null}
                  {pending === "deny" ? "Denying…" : "Deny"}
                </Button>
              </Field>
            )}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
