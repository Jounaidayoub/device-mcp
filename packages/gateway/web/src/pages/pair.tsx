import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

import {
  GatewayValue,
  PlatformPicker,
  suggestedPlatform,
} from "@/components/device-setup"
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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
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

type ApprovedSession = {
  ownerId: string
  baseline: ReadonlyMap<string, boolean>
}

function findNewlyOnlineDevice(
  list: Device[] | undefined,
  baseline: ReadonlyMap<string, boolean>
): Device | undefined {
  if (!list) return undefined
  return list.find((device) => {
    if (!device.online) return false
    const previous = baseline.get(device.id)
    return previous === undefined || previous === false
  })
}

function DeviceCheck({
  ownerId,
  deviceId,
  onOnline,
}: {
  ownerId: string
  deviceId: string
  onOnline: (deviceName: string) => void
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

  useEffect(() => {
    if (device?.online) onOnline(device.name)
  }, [device, onOnline])

  if (device?.online) return null
  if (signedOut) {
    return (
      <p className="text-sm text-muted-foreground">
        Session expired. Open Devices to sign in.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {checking ? (
        <p className="flex items-center gap-2">
          <Spinner aria-hidden="true" />
          Checking connection…
        </p>
      ) : (
        <p>Check ended. Try again or open Devices.</p>
      )}
      {devices.isError ? (
        <p>Couldn’t load device status.</p>
      ) : checked ? (
        <p>
          {device
            ? "Device listed, but not reporting online."
            : "Device ID hasn’t appeared yet."}
        </p>
      ) : null}
    </div>
  )
}

function ApprovedPairing({ ownerId, baseline }: ApprovedSession) {
  const heading = useRef<HTMLHeadingElement>(null)
  const id = useId()
  const [startedAt] = useState(() => Date.now())
  const [autoChecking, setAutoChecking] = useState(true)
  const [deviceId, setDeviceId] = useState("")
  const [check, setCheck] = useState<{ id: string; attempt: number }>()
  const [manualOnlineDevice, setManualOnlineDevice] = useState<string>()

  const autoPoll = useQuery({
    ...devicesQuery(ownerId),
    enabled: !manualOnlineDevice,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchIntervalInBackground: true,
    refetchInterval: (query) => {
      if (manualOnlineDevice || !autoChecking) return false
      if (Date.now() >= startedAt + checkWindowMs) return false
      if (
        query.state.error instanceof ApiError &&
        query.state.error.status === 401
      ) {
        return false
      }
      if (
        query.state.status === "success" &&
        query.state.dataUpdatedAt >= startedAt &&
        findNewlyOnlineDevice(query.state.data, baseline)
      ) {
        return false
      }
      return 2_000
    },
  })

  const autoChecked = autoPoll.isSuccess && autoPoll.dataUpdatedAt >= startedAt
  const matchedDevice = autoChecked
    ? findNewlyOnlineDevice(autoPoll.data, baseline)
    : undefined
  const onlineDevice = manualOnlineDevice ?? matchedDevice?.name
  const autoSignedOut =
    autoPoll.error instanceof ApiError && autoPoll.error.status === 401

  useEffect(() => {
    if (onlineDevice) return
    const timeout = window.setTimeout(
      () => setAutoChecking(false),
      checkWindowMs
    )
    return () => window.clearTimeout(timeout)
  }, [onlineDevice])

  useEffect(() => {
    heading.current?.focus()
  }, [onlineDevice])

  return (
    <Card className="w-full">
      <CardHeader className="gap-2">
        <p
          id={`${id}-status`}
          className="flex items-center gap-2 text-sm font-medium text-success"
        >
          <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0" />
          {onlineDevice ? "Device confirmed" : "Code approved"}
        </p>
        <h1
          ref={heading}
          tabIndex={-1}
          aria-describedby={`${id}-status`}
          data-slot="card-title"
          className="font-display text-2xl leading-tight font-normal tracking-tight text-foreground"
        >
          {onlineDevice ? "Ready to connect an app" : "Finish in your terminal"}
        </h1>
        <CardDescription className="wrap-anywhere">
          {onlineDevice
            ? `${onlineDevice} was online at the last check.`
            : "When Device MCP says it’s connected, open Apps to use your device’s tools."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          <Button
            nativeButton={false}
            render={
              <Link
                to="/dashboard"
                search={{ view: "clients" }}
                hash="connect-an-app"
              />
            }
          >
            Open Apps
            <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link to="/dashboard" />}
          >
            View devices
          </Button>
        </div>
        {!onlineDevice && (
          <>
            {autoSignedOut ? (
              <p className="text-sm text-muted-foreground" role="status">
                Session expired. Open Devices to sign in.
              </p>
            ) : autoChecking ? (
              <p
                className="flex items-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner aria-hidden="true" />
                Waiting for your device to come online…
              </p>
            ) : (
              <p className="text-sm text-muted-foreground" role="status">
                Automatic check ended. You can check by device ID below or open
                Devices.
              </p>
            )}
            <Separator />
            <Collapsible>
              <CollapsibleTrigger className="group inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                Check connection by device ID
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-3">
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (!deviceId.trim()) return
                    setCheck({
                      id: deviceId.trim(),
                      attempt: (check?.attempt ?? 0) + 1,
                    })
                  }}
                >
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel htmlFor={id}>Device ID</FieldLabel>
                      <Input
                        id={id}
                        aria-describedby={`${id}-help`}
                        autoCapitalize="none"
                        autoComplete="off"
                        spellCheck={false}
                        className="font-mono"
                        value={deviceId}
                        onChange={(event) => setDeviceId(event.target.value)}
                      />
                      <FieldDescription id={`${id}-help`}>
                        Paste the ID after{" "}
                        <code className="rounded border border-border/70 bg-code-bg px-1.5 py-0.5 font-mono text-xs text-foreground">
                          connected as
                        </code>{" "}
                        or{" "}
                        <code className="rounded border border-border/70 bg-code-bg px-1.5 py-0.5 font-mono text-xs text-foreground">
                          registered device
                        </code>{" "}
                        in your terminal.
                      </FieldDescription>
                    </Field>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="submit"
                        variant="outline"
                        disabled={!deviceId.trim()}
                      >
                        Check connection
                      </Button>
                      <span className="text-sm text-muted-foreground">
                        Up to 30 seconds
                      </span>
                    </div>
                    <div role="status">
                      {check && check.id === deviceId.trim() && (
                        <DeviceCheck
                          key={check.attempt}
                          ownerId={ownerId}
                          deviceId={check.id}
                          onOnline={setManualOnlineDevice}
                        />
                      )}
                    </div>
                  </FieldGroup>
                </form>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function PairForm({
  initialCode,
  onApprove,
}: {
  initialCode: string
  onApprove: (approved: ApprovedSession) => void
}) {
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
    if (verified && !pending) confirmRef.current?.focus()
  }, [pending, verified])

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
      const baseline = new Map<string, boolean>()
      try {
        const existing = await queryClient.fetchQuery(
          devicesQuery(session.user.id)
        )
        for (const device of existing) {
          baseline.set(device.id, device.online)
        }
      } catch {
        baseline.clear()
      }
      await request("/api/auth/device/approve", successResponse, {
        method: "POST",
        body: JSON.stringify({ userCode }),
      })
      onApprove({ ownerId: session.user.id, baseline })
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
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void verify()
      }}
    >
      <FieldGroup className="gap-4">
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
            placeholder="ABCD-EFGH"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            required
            className="font-mono tracking-widest uppercase"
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
          <Alert variant="warning" role="status">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription id={`${codeId}-confirm`}>
              Only approve if the code matches your terminal.
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription id={`${codeId}-error`}>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex">
          {!ownerId && error ? (
            <Button
              type="button"
              size="lg"
              className="w-full sm:w-auto"
              onClick={() => location.reload()}
            >
              Try again
            </Button>
          ) : verified ? (
            <Button
              ref={confirmRef}
              type="button"
              size="lg"
              className="w-full sm:w-auto"
              disabled={disabled}
              aria-describedby={`${codeId}-confirm`}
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
            <Button
              type="submit"
              size="lg"
              className="w-full sm:w-auto"
              disabled={disabled || !code.trim()}
            >
              {pending === "verify" && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {pending === "verify" ? "Checking code…" : "Check code"}
            </Button>
          )}
        </div>
      </FieldGroup>
    </form>
  )
}

export function PairPage({ initialCode }: { initialCode: string }) {
  const [platform, setPlatform] = useState(suggestedPlatform)
  const [approved, setApproved] = useState<ApprovedSession>()

  if (approved) {
    return (
      <ApprovedPairing
        ownerId={approved.ownerId}
        baseline={approved.baseline}
      />
    )
  }

  return (
    <Card className="w-full">
      <CardHeader>
        <h1
          data-slot="card-title"
          className="font-display text-2xl leading-tight font-normal tracking-tight text-foreground"
        >
          Pair a device
        </h1>
        <CardDescription>
          Enter the pairing code displayed in your terminal.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <PairForm initialCode={initialCode} onApprove={setApproved} />
        {!initialCode && (
          <>
            <Separator />
            <Collapsible>
              <CollapsibleTrigger className="group inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                Need a code?
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3 pt-3">
                <PlatformPicker platform={platform} onChange={setPlatform} />
                <GatewayValue platform={platform} />
                <p className="text-sm text-muted-foreground">
                  Run on the device you want to pair.{" "}
                  <Link
                    to="/dashboard"
                    search={{ view: "setup" }}
                    className="text-link"
                  >
                    View install steps
                  </Link>
                  .
                </p>
              </CollapsibleContent>
            </Collapsible>
          </>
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
