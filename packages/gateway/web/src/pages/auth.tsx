import { Link, useLocation } from "@tanstack/react-router"
import { useState } from "react"

import { GatewayBridgeBanner } from "@/components/artwork"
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
import { errorMessage, request } from "@/lib/api"
import { authRedirect, browserUrl, signInForm, signUpForm } from "@/lib/schemas"

export function AuthPage({ mode }: { mode: "sign-in" | "sign-up" }) {
  const isSignUp = mode === "sign-up"
  const { search } = useLocation()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = event.currentTarget
    setError(null)
    setPending(true)
    try {
      const schema = isSignUp ? signUpForm : signInForm
      const fields = schema.safeParse(Object.fromEntries(new FormData(form)))
      if (!fields.success) {
        throw new Error("Check your account details and try again.")
      }
      const query = new URL(location.href).searchParams
      const oauthQuery =
        query.get("oauth_query") ??
        (query.has("client_id") ? location.search.slice(1) : "")
      const payload = {
        ...fields.data,
        ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
      }
      const endpoint = isSignUp
        ? "/api/auth/sign-up/email"
        : "/api/auth/sign-in/email"
      const result = await request(endpoint, authRedirect, {
        method: "POST",
        body: JSON.stringify(payload),
      })
      if (result.url) {
        location.assign(result.url.href)
        return
      }
      const callbackURL =
        new URL(location.href).searchParams.get("callbackURL") ?? "/dashboard"
      const { data: next } = browserUrl.safeParse(callbackURL)
      location.assign(
        next?.origin === location.origin && next.protocol === location.protocol
          ? next.href
          : "/dashboard"
      )
    } catch (error) {
      setError(errorMessage(error))
      setPending(false)
    }
  }

  return (
    <Card frame="inset" className="w-full overflow-hidden pt-0">
      <div className="pt-3">
        <GatewayBridgeBanner variant="auth" />
      </div>
      <CardHeader>
        <CardTitle>
          <h1 className="workspace-title">
            {isSignUp ? "Create an account" : "Sign in"}
          </h1>
        </CardTitle>
        <CardDescription>
          {isSignUp
            ? "Create an account to connect your devices."
            : "Sign in to continue to Device MCP."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit}>
          <FieldGroup>
            {isSignUp ? (
              <Field data-disabled={pending || undefined}>
                <FieldLabel htmlFor="name">Name</FieldLabel>
                <Input
                  id="name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  required
                  disabled={pending}
                />
              </Field>
            ) : null}
            <Field data-disabled={pending || undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                disabled={pending}
              />
            </Field>
            <Field data-disabled={pending || undefined}>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={isSignUp ? "new-password" : "current-password"}
                minLength={isSignUp ? 8 : undefined}
                required
                disabled={pending}
              />
            </Field>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={pending}
            >
              {pending ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : null}
              {pending
                ? isSignUp
                  ? "Creating account…"
                  : "Signing in…"
                : isSignUp
                  ? "Create an account"
                  : "Sign in"}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="justify-center">
        <p className="text-sm text-muted-foreground">
          {isSignUp ? "Already have an account? " : "New to Device MCP? "}
          <Link
            to={isSignUp ? "/sign-in" : "/sign-up"}
            search={search}
            className="text-link"
          >
            {isSignUp ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </CardFooter>
    </Card>
  )
}
