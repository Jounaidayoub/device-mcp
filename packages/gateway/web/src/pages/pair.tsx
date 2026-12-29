import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { CheckIcon, CircleCheckIcon } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

import {
  GatewayValue,
  PlatformPicker,
  suggestedPlatform,
} from "@/components/device-setup"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { devicesQuery } from "@/lib/devices-query"
import { dashboardSessionQuery } from "@/lib/query-client"
import {
  deviceCode,
  pairingCode,
  successResponse,
  type Device,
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

const checkWindowMs = 30_000

function DeviceCheck({
  ownerId,
  deviceId,
}: {
  ownerId: string
  deviceId: string
}) {
  const [startedAt] = useState(() => Date.now())
  const [checking, setChecking] = useState(true)
  const findDevice = (list?: Device[]) =>
    list?.find((device) => device.id === deviceId)
  const devices = useQuery({
    ...devicesQuery(ownerId),
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchIntervalInBackground: true,
    refetchInterval: (query) =>
      checking &&
      Date.now() < startedAt + checkWindowMs &&
      !(
        query.state.error instanceof ApiError &&
        query.state.error.status === 401
      ) &&
      !(
        query.state.status === "success" &&
        query.state.dataUpdatedAt >= startedAt &&
        findDevice(query.state.data)?.online
      )
        ? 2_000
        : false,
  })
  const checked = devices.isSuccess && devices.dataUpdatedAt >= startedAt
  const device = checked ? findDevice(devices.data) : undefined
  const signedOut =
    devices.error instanceof ApiError && devices.error.status === 401

  useEffect(() => {
    const timeout = window.setTimeout(() => setChecking(false), checkWindowMs)
    return () => window.clearTimeout(timeout)
  }, [])

  return (
    <p className="text-sm wrap-anywhere">
      {device?.online ? (
        <>
          {device.name} was online at the last check. You can now choose an app.
        </>
      ) : signedOut ? (
        <>Your session expired. Open Devices to sign in and check again.</>
      ) : (
        <>
          {devices.isError && "Could not reach Devices. "}
          {checked &&
            (device
              ? "This device is listed but isn’t reporting online yet. "
              : "This device ID hasn’t appeared in Devices yet. ")}
          {checking
            ? "Checking for up to 30 seconds…"
            : "Automatic checks stopped. Check again or view Devices."}
        </>
      )}
    </p>
  )
}

function ConnectionCheck({ ownerId }: { ownerId: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const id = useId()
  const [deviceId, setDeviceId] = useState("")
  const [check, setCheck] = useState<{ id: string; attempt: number }>()

  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <div className="flex flex-col gap-4">
      <Alert role="note">
        <CircleCheckIcon aria-hidden="true" />
        <AlertTitle>
          <h2 ref={heading} tabIndex={-1}>
            Code approved
          </h2>
        </AlertTitle>
        <AlertDescription>
          Return to your terminal and wait for Device MCP to finish connecting.
          When it connects, you’re ready to choose an app.
        </AlertDescription>
      </Alert>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!deviceId.trim()) return
          setCheck({ id: deviceId.trim(), attempt: (check?.attempt ?? 0) + 1 })
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={id}>Device ID (optional)</FieldLabel>
            <Input
              id={id}
              aria-describedby={`${id}-help`}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
            />
            <FieldDescription id={`${id}-help`}>
              To confirm this device here, paste the ID your terminal prints
              after <code>connected as</code> or <code>registered device</code>.
            </FieldDescription>
          </Field>
          <Field>
            <Button type="submit" variant="outline" disabled={!deviceId.trim()}>
              Check connection
            </Button>
          </Field>
        </FieldGroup>
      </form>
      <div role="status">
        {check && check.id === deviceId.trim() && (
          <DeviceCheck
            key={check.attempt}
            ownerId={ownerId}
            deviceId={check.id}
          />
        )}
      </div>
      <Link
        to="/dashboard"
        search={{ view: "clients" }}
        hash="connect-an-app"
        className={buttonVariants({ className: "self-start" })}
      >
        Choose an app
      </Link>
    </div>
  )
}

function PairForm({ initialCode }: { initialCode: string }) {
  const queryClient = useQueryClient()
  const codeId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)
  const [code, setCode] = useState(initialCode)
  const [ownerId, setOwnerId] = useState<string>()
  const [verified, setVerified] = useState<DeviceCode | null>(null)
  const [pending, setPending] = useState<"session" | "verify" | "pair" | null>(
    "session"
  )
  const [error, setError] = useState("")
  const [paired, setPaired] = useState(false)
  const disabled = !ownerId || pending !== null
  const codeInvalid = Boolean(error && ownerId && !verified)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    queryClient
      .fetchQuery(dashboardSessionQuery)
      .then(async (session) => {
        if (signal.aborted) return
        if (!session) {
          signInForCurrentPage()
          return
        }
        setOwnerId(session.user.id)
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
  }, [initialCode, queryClient])

  useEffect(() => {
    if (verified && !pending && !paired) confirmRef.current?.focus()
  }, [paired, pending, verified])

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
      const session = await queryClient.fetchQuery(dashboardSessionQuery)
      if (!session || session.user.id !== ownerId) {
        signInForCurrentPage(
          `/device?${new URLSearchParams({ user_code: userCode })}`
        )
        return
      }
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

  if (paired && ownerId) return <ConnectionCheck ownerId={ownerId} />

  return (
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
          data-invalid={codeInvalid || undefined}
        >
          <FieldLabel htmlFor={codeId}>Code from your terminal</FieldLabel>
          <Input
            id={codeId}
            name="user_code"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            required
            value={code}
            disabled={disabled}
            aria-invalid={codeInvalid || undefined}
            aria-describedby={codeInvalid ? `${codeId}-error` : undefined}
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
            <AlertDescription id={`${codeId}-error`}>{error}</AlertDescription>
          </Alert>
        )}
        <Field>
          {!ownerId && error ? (
            <Button type="button" size="lg" onClick={() => location.reload()}>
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
              {pending === "pair" ? "Approving…" : "Approve code"}
            </Button>
          ) : (
            <Button type="submit" size="lg" disabled={disabled || !code.trim()}>
              {pending === "verify" && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {pending === "verify" ? "Checking code…" : "Check code"}
            </Button>
          )}
        </Field>
      </FieldGroup>
    </form>
  )
}

export function PairPage({ initialCode }: { initialCode: string }) {
  const [platform, setPlatform] = useState(suggestedPlatform)

  return (
    <Card frame="inset">
      <CardHeader>
        <CardTitle>
          <h1 className="workspace-title">Pair a device</h1>
        </CardTitle>
        <CardDescription>
          Enter the one-time code shown in your terminal to link the device to
          your account.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <PairForm initialCode={initialCode} />
        {!initialCode && (
          <details>
            <summary className="text-link w-fit cursor-pointer">
              Need a pairing code?
            </summary>
            <div className="flex flex-col gap-3 pt-3">
              <p className="text-muted-foreground">
                Run this command on the computer you want to pair. If Device MCP
                is not installed,{" "}
                <Link
                  to="/dashboard"
                  search={{ view: "setup" }}
                  className="text-link"
                >
                  see device setup
                </Link>
                .
              </p>
              <PlatformPicker platform={platform} onChange={setPlatform} />
              <GatewayValue platform={platform} />
            </div>
          </details>
        )}
      </CardContent>
      <CardFooter>
        <Link to="/dashboard" className="text-link text-sm">
          Back to devices
        </Link>
      </CardFooter>
    </Card>
  )
}
