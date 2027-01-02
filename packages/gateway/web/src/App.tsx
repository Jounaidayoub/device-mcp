import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Link,
  Outlet,
  useLocation,
  useMatch,
  useRouter,
} from "@tanstack/react-router"
import {
  ActivityIcon,
  AppWindowIcon,
  CircleAlertIcon,
  LaptopIcon,
  LogOutIcon,
  TerminalIcon,
} from "lucide-react"
import { Suspense, useEffect, useLayoutEffect, useRef } from "react"

import { BrandMark } from "@/components/artwork"
import {
  ActivityLoadingSkeleton,
  WorkspaceLoadingSkeleton,
} from "@/components/loading-skeletons"
import { ThemeToggle } from "@/components/theme-toggle"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import {
  WorkspaceEndcap,
  WorkspaceHeader,
  WorkspaceMain,
  WorkspaceShell,
} from "@/components/workspace-shell"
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
  { name: "Devices", view: undefined, icon: LaptopIcon },
  { name: "Activity", view: "activity", icon: ActivityIcon },
  { name: "Apps", view: "clients", icon: AppWindowIcon },
  { name: "Setup", view: "setup", icon: TerminalIcon },
] as const

function DashboardNavigation({ current }: { current: string }) {
  return (
    <nav
      aria-label="Main navigation"
      className="order-3 grid w-full grid-cols-4 gap-1 sm:order-none sm:ml-2 sm:flex sm:w-auto sm:items-center"
    >
      {dashboardLinks.map(({ name, view, icon: Icon }) => {
        const active = name === current
        return (
          <Link
            key={name}
            to="/dashboard"
            search={{ view }}
            activeOptions={{ explicitUndefined: true }}
            aria-current={active ? "page" : undefined}
            className={cn(
              buttonVariants({
                variant: active ? "secondary" : "ghost",
                size: "sm",
              }),
              "w-full justify-center gap-1.5 sm:w-auto",
              active ? "text-foreground" : "text-muted-foreground"
            )}
          >
            <Icon data-icon="inline-start" aria-hidden="true" className="hidden sm:block" />
            {name}
          </Link>
        )
      })}
    </nav>
  )
}

function useSignOut() {
  const queryClient = useQueryClient()
  return useMutation({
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
}

export function NotFoundPage() {
  return (
    <Card className="w-full">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleAlertIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <h1 className="workspace-title">Page not found</h1>
          </EmptyTitle>
          <EmptyDescription>
            The page you are looking for does not exist or has moved.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link to="/dashboard" className={buttonVariants()}>
            Go to devices
          </Link>
        </EmptyContent>
      </Empty>
    </Card>
  )
}

export default function App() {
  const { pathname: path, searchStr, hash } = useLocation()
  const router = useRouter()
  const main = useRef<HTMLElement>(null)
  const previousPage = useRef(`${path}${searchStr}`)
  const isDashboard = path === "/dashboard"
  const width = isDashboard ? "wide" : "narrow"
  const dashboard = useMatch({ from: "/dashboard", shouldThrow: false })
  const current =
    dashboardLinks.find(({ view }) => view === dashboard?.search.view)?.name ??
    "Devices"
  const signOut = useSignOut()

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
    <WorkspaceShell width={width} stickyHeader={isDashboard}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-40 focus:rounded-md focus:border focus:bg-popover focus:px-3 focus:py-2 focus:text-sm focus:text-popover-foreground focus:shadow-md"
      >
        Skip to content
      </a>
      <WorkspaceHeader sticky={isDashboard}>
        <Link
          to="/dashboard"
          className="inline-flex min-h-8 items-center gap-2 rounded-md text-sm font-semibold tracking-tight text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <span className="grid size-7 place-items-center rounded-sm border border-border bg-card text-foreground btn-tactile">
            <BrandMark />
          </span>
          Device MCP
        </Link>
        {isDashboard && <DashboardNavigation current={current} />}
        <div className="ml-auto flex items-center gap-1">
          <ThemeToggle />
          {isDashboard && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={signOut.isPending}
              onClick={() => signOut.mutate()}
              aria-label={signOut.isPending ? "Signing out" : "Sign out"}
            >
              {signOut.isPending ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <LogOutIcon data-icon="inline-start" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {signOut.isPending ? "Signing out…" : "Sign out"}
              </span>
            </Button>
          )}
        </div>
      </WorkspaceHeader>
      <WorkspaceMain
        ref={main}
        id="main-content"
        tabIndex={-1}
        className={cn(
          "outline-none",
          isDashboard ? "py-6 sm:py-8" : "py-10 sm:py-16"
        )}
      >
        {signOut.error && (
          <Alert variant="destructive" className="mb-6">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{errorMessage(signOut.error)}</AlertDescription>
          </Alert>
        )}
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
      </WorkspaceMain>
      <WorkspaceEndcap />
    </WorkspaceShell>
  )
}
