import { CircleAlertIcon, NetworkIcon } from "lucide-react"
import { lazy, Suspense, useEffect, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { errorMessage, request } from "@/lib/api"
import { successResponse } from "@/lib/schemas"
import { cn } from "@/lib/utils"
import { AuthPage } from "@/pages/auth"
import { ClientsPage } from "@/pages/clients"
import { ConsentPage } from "@/pages/consent"
import { DashboardPage } from "@/pages/dashboard"
import { DeviceDetailPage } from "@/pages/device-detail"
import { PairPage } from "@/pages/pair"
import { SetupPage } from "@/pages/setup"

const ActivityPage = lazy(async () => ({
  default: (await import("@/pages/activity")).ActivityPage,
}))

const pages = new Map(
  Object.entries({
    "/dashboard": { title: "Devices", Page: DashboardPage },
    "/device": { title: "Pair a device", Page: PairPage },
    "/sign-in": { title: "Sign in", Page: () => <AuthPage mode="sign-in" /> },
    "/sign-up": {
      title: "Create an account",
      Page: () => <AuthPage mode="sign-up" />,
    },
    "/consent": { title: "Authorize access", Page: ConsentPage },
  })
)

const dashboardLinks = [
  { name: "Devices", href: "/dashboard" },
  { name: "Activity", href: "/dashboard?view=activity" },
  { name: "Apps", href: "/dashboard?view=clients" },
  { name: "Setup", href: "/dashboard?view=setup" },
]

function DashboardNavigation({ current }: { current: string }) {
  return (
    <nav
      aria-label="Main navigation"
      className="order-3 grid w-full grid-cols-4 gap-1 font-mono sm:order-none sm:flex sm:w-auto md:ml-4"
    >
      {dashboardLinks.map(({ name, href }) => (
        <a
          key={href}
          href={href}
          aria-current={name === current ? "page" : undefined}
          className={cn(
            buttonVariants({
              variant: name === current ? "secondary" : "ghost",
              size: "lg",
            }),
            "px-1 sm:px-3"
          )}
        >
          {name}
        </a>
      ))}
    </nav>
  )
}

function SignOut() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  async function signOut() {
    setPending(true)
    setError("")
    try {
      await request("/api/auth/sign-out", successResponse, {
        method: "POST",
        body: "{}",
      })
      window.location.assign("/sign-in")
    } catch (error) {
      setError(errorMessage(error))
      setPending(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        disabled={pending}
        onClick={signOut}
        className="ml-auto"
      >
        {pending && <Spinner data-icon="inline-start" aria-hidden="true" />}
        {pending ? "Signing out…" : "Sign out"}
      </Button>
      {error && (
        <Alert variant="destructive" className="basis-full">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </>
  )
}

export default function App() {
  const path = window.location.pathname
  const query = new URLSearchParams(window.location.search)
  const isDashboard = path === "/dashboard"
  const device = query.get("device")
  const view = query.get("view")
  const current =
    view === "activity"
      ? "Activity"
      : view === "clients"
        ? "Apps"
        : view === "setup"
          ? "Setup"
          : "Devices"
  const page = pages.get(path)
  const Page = page?.Page

  useEffect(() => {
    const title = isDashboard
      ? device && current === "Devices"
        ? "Device details"
        : current
      : page?.title
    document.title = `${title ?? "Page not found"} · Device MCP`
  }, [current, device, isDashboard, page])

  let content = Page ? (
    <Page />
  ) : (
    <div className="flex flex-col items-start gap-4">
      <h1 className="workspace-title">Page not found</h1>
      <a href="/dashboard" className={buttonVariants()}>
        Go to devices
      </a>
    </div>
  )
  if (isDashboard) {
    if (current === "Activity") content = <ActivityPage />
    else if (current === "Apps") content = <ClientsPage />
    else if (current === "Setup") content = <SetupPage />
    else if (device) content = <DeviceDetailPage id={device} />
  }

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-40 focus:rounded-md focus:bg-popover focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header
        data-dashboard={isDashboard || undefined}
        className={cn(
          "workspace-header border-b border-border bg-background",
          isDashboard && "sticky top-0 z-30"
        )}
      >
        <div className="mx-auto flex min-h-16 w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-8">
          <a
            href="/"
            className="inline-flex min-h-10 items-center gap-2.5 rounded-md font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            <span className="grid size-8 place-items-center rounded-lg border border-action-edge bg-action text-primary">
              <NetworkIcon className="size-4" aria-hidden="true" />
            </span>
            Device MCP
          </a>
          {isDashboard && (
            <>
              <DashboardNavigation current={current} />
              <SignOut />
            </>
          )}
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          "workspace-frame mx-auto grow px-4 sm:px-8",
          isDashboard ? "py-8 sm:py-12" : "py-10 sm:py-16"
        )}
      >
        <Suspense
          fallback={
            <p role="status" className="text-sm text-muted-foreground">
              Loading page…
            </p>
          }
        >
          {content}
        </Suspense>
      </main>
      <div aria-hidden="true" className="workspace-endcap" />
    </>
  )
}
