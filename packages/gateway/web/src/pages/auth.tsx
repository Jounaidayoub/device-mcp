import { Link, useLocation } from "@tanstack/react-router"
import { CircleAlertIcon, EyeIcon, EyeOffIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { z } from "zod"

import googleLogo from "@/assets/google-g.svg?no-inline"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card"
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { errorMessage, request } from "@/lib/api"
import { authRedirect, browserUrl, signInForm, signUpForm } from "@/lib/schemas"

const authProviders = z.object({ google: z.boolean() })

export function AuthPage({ mode }: { mode: "sign-in" | "sign-up" }) {
  const isSignUp = mode === "sign-up"
  const { search } = useLocation()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [googleEnabled, setGoogleEnabled] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    request("/api/auth-providers", authProviders, { signal: controller.signal })
      .then((providers) => {
        if (!controller.signal.aborted) setGoogleEnabled(providers.google)
      })
      .catch(() => {
        if (!controller.signal.aborted) setGoogleEnabled(false)
      })
    return () => controller.abort()
  }, [])

  function callbackUrl() {
    const candidate =
      new URL(location.href).searchParams.get("callbackURL") ?? "/dashboard"
    const parsed = browserUrl.safeParse(candidate)
    if (
      !parsed.success ||
      parsed.data.origin !== location.origin ||
      parsed.data.protocol !== location.protocol
    ) {
      return new URL("/dashboard", location.origin).href
    }
    return parsed.data.href
  }

  async function handleGoogleSignIn() {
    if (pending) return
    setError(null)
    setPending(true)
    try {
      const result = await request("/api/auth/sign-in/social", authRedirect, {
        method: "POST",
        body: JSON.stringify({
          provider: "google",
          callbackURL: callbackUrl(),
          disableRedirect: true,
        }),
      })
      if (!result.url) throw new Error("Google sign-in could not be started.")
      location.assign(result.url.href)
    } catch (error) {
      const message = errorMessage(error)
      setError(
        /account[\s_]+not[\s_]+linked/i.test(message)
          ? "This Google account isn’t linked to your existing account. Sign in with your email and password first; linking Google requires an authenticated account."
          : message
      )
      setPending(false)
    }
  }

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
    <Card className="w-full">
      <CardHeader>
        <h1
          data-slot="card-title"
          className="font-display text-2xl leading-tight font-normal tracking-tight text-foreground"
        >
          {isSignUp ? "Create an account" : "Sign in"}
        </h1>
        <CardDescription>
          {isSignUp
            ? "Create an account to connect your devices."
            : "Sign in to continue to Device MCP."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {googleEnabled ? (
          <div className="flex flex-col gap-5">
            <Button
              type="button"
              size="lg"
              variant="outline"
              className="w-full"
              disabled={pending}
              onClick={() => void handleGoogleSignIn()}
            >
              {pending ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <img
                  src={googleLogo}
                  alt=""
                  aria-hidden="true"
                  data-icon="inline-start"
                  className="size-4 shrink-0"
                />
              )}
              Continue with Google
            </Button>
            <FieldSeparator className="my-0 *:data-[slot=field-separator-content]:bg-card">
              or
            </FieldSeparator>
          </div>
        ) : null}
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
              <InputGroup data-disabled={pending || undefined}>
                <InputGroupInput
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={isSignUp ? "new-password" : "current-password"}
                  minLength={isSignUp ? 8 : undefined}
                  required
                  disabled={pending}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-xs"
                    disabled={pending}
                    aria-label={
                      showPassword ? "Hide password" : "Show password"
                    }
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((current) => !current)}
                  >
                    {showPassword ? (
                      <EyeOffIcon aria-hidden="true" />
                    ) : (
                      <EyeIcon aria-hidden="true" />
                    )}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>
            {error ? (
              <Alert variant="destructive">
                <CircleAlertIcon aria-hidden="true" />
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
