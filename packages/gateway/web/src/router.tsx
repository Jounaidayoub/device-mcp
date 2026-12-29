import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useLocation,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router"
import type { QueryClient } from "@tanstack/react-query"
import { z } from "zod"

import App, { NotFoundPage } from "@/App"
import {
  ActivityLoadingSkeleton,
  WorkspaceLoadingSkeleton,
} from "@/components/loading-skeletons"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { errorMessage } from "@/lib/api"
import { dashboardSessionQuery, queryClient } from "@/lib/query-client"

const dashboardSearch = z.object({
  view: z.enum(["activity", "clients", "setup"]).optional().catch(undefined),
  device: z.string().min(1).optional().catch(undefined),
  deviceId: z.string().min(1).optional().catch(undefined),
  runId: z.string().min(1).optional().catch(undefined),
})

const pairSearch = z.object({
  user_code: z.string().trim().optional().catch(undefined),
})

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: App,
  notFoundComponent: NotFoundPage,
})

const ActivityPage = lazyRouteComponent(
  () => import("@/pages/activity"),
  "ActivityPage"
)
const AuthPage = lazyRouteComponent(() => import("@/pages/auth"), "AuthPage")
const ClientsPage = lazyRouteComponent(
  () => import("@/pages/clients"),
  "ClientsPage"
)
const ConsentPage = lazyRouteComponent(
  () => import("@/pages/consent"),
  "ConsentPage"
)
const DashboardPage = lazyRouteComponent(
  () => import("@/pages/dashboard"),
  "DashboardPage"
)
const DeviceDetailPage = lazyRouteComponent(
  () => import("@/pages/device-detail"),
  "DeviceDetailPage"
)
const PairPage = lazyRouteComponent(() => import("@/pages/pair"), "PairPage")
const SetupPage = lazyRouteComponent(() => import("@/pages/setup"), "SetupPage")

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/dashboard", replace: true })
  },
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboard",
  validateSearch: dashboardSearch,
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.fetchQuery(dashboardSessionQuery)
    if (!session) {
      const search = new URLSearchParams({ callbackURL: location.href })
      throw redirect({
        href: `/sign-in?${search}`,
        reloadDocument: true,
        replace: true,
      })
    }
    return { ownerId: session.user.id }
  },
  component: DashboardRoute,
  pendingComponent: DashboardPending,
  errorComponent: DashboardError,
})

function DashboardRoute() {
  const { view, device, deviceId, runId } = dashboardRoute.useSearch()
  const { ownerId } = dashboardRoute.useRouteContext()
  if (view === "activity") {
    return (
      <ActivityPage
        key={JSON.stringify([ownerId, deviceId, runId])}
        ownerId={ownerId}
      />
    )
  }
  if (view === "clients") return <ClientsPage key={ownerId} ownerId={ownerId} />
  if (view === "setup") return <SetupPage />
  if (device)
    return (
      <DeviceDetailPage
        key={`${ownerId}:${device}`}
        id={device}
        ownerId={ownerId}
      />
    )
  return <DashboardPage key={ownerId} ownerId={ownerId} />
}

function DashboardPending() {
  const { search } = useLocation()
  return search.view === "activity" ? (
    <ActivityLoadingSkeleton />
  ) : (
    <WorkspaceLoadingSkeleton />
  )
}

function DashboardError({ error }: ErrorComponentProps) {
  const router = useRouter()
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{errorMessage(error)}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void router.invalidate()}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  )
}

const pairRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/device",
  validateSearch: pairSearch,
  component: () => {
    const { user_code: code } = pairRoute.useSearch()
    return <PairPage key={code} initialCode={code ?? ""} />
  },
})

const consentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/consent",
  component: ConsentPage,
})

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  component: () => <AuthPage mode="sign-in" />,
})

const signUpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-up",
  component: () => <AuthPage mode="sign-up" />,
})

const routeTree = rootRoute.addChildren([
  indexRoute,
  dashboardRoute,
  pairRoute,
  consentRoute,
  signInRoute,
  signUpRoute,
])

export const router = createRouter({
  routeTree,
  context: { queryClient },
  scrollRestoration: true,
  parseSearch: (search) => {
    const params = new URLSearchParams(search)
    return Object.fromEntries(
      [...new Set(params.keys())].map((key) => {
        const values = params.getAll(key)
        return [key, values.length === 1 ? values[0] : values]
      })
    )
  },
  stringifySearch: (search) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(search)) {
      const values = Array.isArray(value) ? value : [value]
      for (const entry of values) {
        if (typeof entry === "string") params.append(key, entry)
      }
    }
    return params.size ? `?${params}` : ""
  },
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
