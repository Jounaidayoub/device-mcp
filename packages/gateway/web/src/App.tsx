import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Link,
  Outlet,
  useLocation,
  useMatch,
  useRouter,
} from "@tanstack/react-router"
import { CircleAlertIcon, NetworkIcon } from "lucide-react"
import { Suspense, useEffect, useLayoutEffect, useRef } from "react"

import {
  ActivityLoadingSkeleton,
  WorkspaceLoadingSkeleton,
} from "@/components/loading-skeletons"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { errorMessage, request } from "@/lib/api"
import { successResponse } from "@/lib/schemas"
import { cn } from "@/lib/utils"

const pageTitles = new Map([
  ["/device", "Pair a device"],
  ["/sign-in", "Sign in"],
  ["/sign-up", "Create an account"],
  ["/consent", "Authorize access"],
])

const dashboardLinks = [
  { name: "Devices", view: undefined },
  { name: "Activity", view: "activity" },
  { name: "Apps", view: "clients" },
  { name: "Setup", view: "setup" },
] as const

function DashboardNavigation({ current }: { current: string }) {
  return (
    <nav
      aria-label="Main navigation"
      className="order-3 grid w-full grid-cols-4 gap-1 font-mono sm:order-none sm:flex sm:w-auto md:ml-4"
    >
      {dashboardLinks.map(({ name, view }) => (
        <Link
          key={name}
          to="/dashboard"
          search={{ view }}
          activeOptions={{ explicitUndefined: true }}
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
        </Link>
      ))}
    </nav>
  )
}

function SignOut() {
  const queryClient = useQueryClient()
  const { mutate, isPending, error } = useMutation({
    mutationFn: () =>
      request("/api/auth/sign-out", successResponse, {
        method: "POST",
        body: "{}",
      }),
    onSuccess: () => {
      queryClient.clear()
      window.location.assign("/sign-in")
    },
  })

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        disabled={isPending}
        onClick={() => mutate()}
        className="ml-auto"
      >
        {isPending && <Spinner data-icon="inline-start" aria-hidden="true" />}
        {isPending ? "Signing out…" : "Sign out"}
      </Button>
      {error && (
        <Alert variant="destructive" className="basis-full">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}
    </>
  )
}

export function NotFoundPage() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="workspace-title">Page not found</h1>
      <Link to="/dashboard" className={buttonVariants()}>
        Go to devices
      </Link>
    </div>
  )
}

export default function App() {
  const { pathname: path, searchStr, hash } = useLocation()
  const router = useRouter()
  const main = useRef<HTMLElement>(null)
  const previousPage = useRef(`${path}${searchStr}`)
  const isDashboard = path === "/dashboard"
  const dashboard = useMatch({ from: "/dashboard", shouldThrow: false })
  const current =
    dashboardLinks.find(({ view }) => view === dashboard?.search.view)?.name ??
    "Devices"

  useEffect(() => {
    const title = isDashboard
      ? dashboard?.search.device && current === "Devices"
        ? "Device details"
        : current
      : pageTitles.get(path)
    document.title = `${title ?? "Page not found"} · Device MCP`
  }, [current, dashboard?.search.device, isDashboard, path])

  useLayoutEffect(() => {
    const nextPage = `${path}${searchStr}`
    if (previousPage.current === nextPage) return
    previousPage.current = nextPage
    if (hash) return
    main.current?.focus({ preventScroll: true })
  }, [path, searchStr, hash])

  useEffect(() => {
    if (!isDashboard) return
    function recheckSession() {
      if (document.visibilityState === "visible") void router.invalidate()
    }
    document.addEventListener("visibilitychange", recheckSession)
    return () =>
      document.removeEventListener("visibilitychange", recheckSession)
  }, [isDashboard, router])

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
          <Link
            to="/dashboard"
            className="inline-flex min-h-10 items-center gap-2.5 rounded-md font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            <span className="grid size-8 place-items-center rounded-lg border border-action-edge bg-action text-primary">
              <NetworkIcon className="size-4" aria-hidden="true" />
            </span>
            Device MCP
          </Link>
          {isDashboard && (
            <>
              <DashboardNavigation current={current} />
              <SignOut />
            </>
          )}
        </div>
      </header>
      <main
        ref={main}
        id="main-content"
        tabIndex={-1}
        className={cn(
          "workspace-frame mx-auto grow px-4 sm:px-8",
          isDashboard ? "py-8 sm:py-12" : "py-10 sm:py-16"
        )}
      >
        <Suspense
          fallback={
            current === "Activity" ? (
              <ActivityLoadingSkeleton />
            ) : (
              <WorkspaceLoadingSkeleton />
            )
          }
        >
          <Outlet />
        </Suspense>
      </main>
      <div aria-hidden="true" className="workspace-endcap" />
    </>
  )
}
