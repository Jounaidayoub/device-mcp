import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BlocksIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  SparklesIcon,
} from "lucide-react"
import { useEffect, useId, useRef, useState, type RefObject } from "react"
import type { z } from "zod"

import {
  DeviceConnectionStatus,
  DevicePlatformIcon,
  devicePlatformLabel,
} from "@/components/device-platform"
import {
  CopyButton,
  ErrorAlert,
  PageHeader,
  RefreshButton,
} from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  ApiError,
  errorMessage,
  request,
  signInForCurrentPage,
} from "@/lib/api"
import { deviceDetailQuery, devicesQuery } from "@/lib/devices-query"
import { formatBytes, formatDateTime } from "@/lib/format"
import { dashboardSessionQuery } from "@/lib/query-client"
import {
  emptyResponse,
  mcpServerSettingResponse,
  skillSettingResponse,
  type Device,
  type DeviceDetail,
  type DeviceMcpServer,
  type DeviceMcpTool,
  type DeviceSkill,
} from "@/lib/schemas"
import { cn } from "@/lib/utils"

const INITIAL_VISIBLE_TOOLS = 8
const LONG_TOOL_DESCRIPTION_CHARS = 105

function InlineCodeText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g)
  return (
    <>
      {parts.map((part, index) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <code
            key={index}
            className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.9em] text-foreground/90"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={index}>{part}</span>
        )
      )}
    </>
  )
}

function ToolName({
  serverName,
  toolName,
}: {
  serverName: string
  toolName: string
}) {
  const prefix = `${serverName}_`
  if (!toolName.startsWith(prefix) || toolName.length <= prefix.length) {
    return (
      <code className="font-mono text-xs font-medium text-foreground wrap-anywhere">
        {toolName}
      </code>
    )
  }
  return (
    <code className="font-mono text-xs font-medium wrap-anywhere">
      <span className="text-muted-foreground/65">{prefix}</span>
      <span className="text-foreground">{toolName.slice(prefix.length)}</span>
    </code>
  )
}

function McpToolRow({
  serverName,
  tool,
}: {
  serverName: string
  tool: DeviceMcpTool
}) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const isLong =
    tool.description.includes("\n") ||
    tool.description.length > LONG_TOOL_DESCRIPTION_CHARS

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(8.5rem,11.5rem)_minmax(0,1fr)_auto] sm:items-baseline">
        <ToolName serverName={serverName} toolName={tool.name} />
        {tool.description ? (
          <p className="line-clamp-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
            <InlineCodeText text={tool.description} />
          </p>
        ) : (
          <span />
        )}
        {isLong ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${expanded ? "Hide" : "Show"} full description for ${tool.name}`}
            onClick={() => setExpanded((current) => !current)}
            className="inline-flex w-fit items-center gap-1 rounded-sm font-mono text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {expanded ? "Less" : "More"}
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 transition-transform motion-reduce:transition-none",
                expanded && "rotate-180"
              )}
            />
          </button>
        ) : null}
      </div>
      {isLong && expanded ? (
        <div
          id={detailsId}
          className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-muted/35 px-3 py-2.5"
        >
          <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground/75">
            Agent description
          </span>
          <p className="whitespace-pre-line text-xs leading-relaxed text-muted-foreground wrap-anywhere">
            <InlineCodeText text={tool.description} />
          </p>
        </div>
      ) : null}
    </li>
  )
}

type DeviceDetailPageProps = {
  id: string
  ownerId: string
}

type SettingResponse = z.output<typeof mcpServerSettingResponse>

function updateCachedMcpServer(
  current: DeviceDetail | undefined,
  serverName: string,
  enabled: boolean
): DeviceDetail | undefined {
  if (!current) return current
  const mcpServers = current.mcpServers.flatMap((server) => {
    if (server.name !== serverName) return [server]
    if (!server.connected && enabled) return []
    return [{ ...server, enabled }]
  })
  return { ...current, mcpServers }
}

function updateCachedSkill(
  current: DeviceDetail | undefined,
  skillName: string,
  enabled: boolean
): DeviceDetail | undefined {
  if (!current) return current
  const skills = current.skills.flatMap((skill) => {
    if (skill.name !== skillName) return [skill]
    if (!skill.connected && enabled) return []
    return [{ ...skill, enabled }]
  })
  return { ...current, skills }
}

function useCatalogToggle({
  deviceId,
  ownerId,
  endpoint,
  schema,
  updateCache,
  mountedRef,
}: {
  deviceId: string
  ownerId: string
  endpoint: string
  schema: z.ZodType<SettingResponse>
  updateCache: (
    current: DeviceDetail | undefined,
    name: string,
    enabled: boolean
  ) => DeviceDetail | undefined
  mountedRef: RefObject<boolean>
}) {
  const [pendingItems, setPendingItems] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [error, setError] = useState("")
  const [statusMessage, setStatusMessage] = useState("")
  const pendingCountRef = useRef(0)
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: ({
      itemName,
      enabled,
    }: {
      itemName: string
      enabled: boolean
      connected: boolean
      mutationOwnerId: string
      mutationDeviceId: string
    }) =>
      request(endpoint, schema, {
        method: "PATCH",
        body: JSON.stringify({ name: itemName, enabled }),
      }),
    onMutate: ({ itemName }) => {
      pendingCountRef.current += 1
      setError("")
      setPendingItems((current) => {
        const next = new Set(current)
        next.add(itemName)
        return next
      })
    },
    onSuccess: (updated, { connected, mutationOwnerId, mutationDeviceId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      queryClient.setQueryData<DeviceDetail>(
        deviceDetailQuery(mutationOwnerId, mutationDeviceId).queryKey,
        (current) => updateCache(current, updated.name, updated.enabled)
      )
      if (mountedRef.current) {
        setStatusMessage(
          !connected
            ? `${updated.name} allowed`
            : updated.enabled
              ? `${updated.name} exposed`
              : `${updated.name} hidden`
        )
      }
      void queryClient.invalidateQueries({
        queryKey: devicesQuery(mutationOwnerId).queryKey,
      })
    },
    onError: (cause, { mutationOwnerId }) => {
      if (!mountedRef.current) return
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage()
        return
      }
      setError(errorMessage(cause))
    },
    onSettled: (
      _data,
      _error,
      { itemName, mutationOwnerId, mutationDeviceId }
    ) => {
      pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
      if (mountedRef.current) {
        setPendingItems((current) => {
          if (!current.has(itemName)) return current
          const next = new Set(current)
          next.delete(itemName)
          return next
        })
      }
      if (
        pendingCountRef.current === 0 &&
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id ===
          mutationOwnerId
      ) {
        void queryClient.invalidateQueries({
          queryKey: deviceDetailQuery(mutationOwnerId, mutationDeviceId)
            .queryKey,
        })
      }
    },
  })

  function toggle(itemName: string, enabled: boolean, connected: boolean) {
    if (pendingItems.has(itemName)) return
    mutation.mutate({
      itemName,
      enabled,
      connected,
      mutationOwnerId: ownerId,
      mutationDeviceId: deviceId,
    })
  }

  return { pendingItems, error, statusMessage, toggle }
}

function McpServerRow({
  server,
  pending,
  onToggle,
}: {
  server: DeviceMcpServer
  pending: boolean
  onToggle: (name: string, enabled: boolean, connected: boolean) => void
}) {
  const switchId = useId()
  const descriptionId = useId()
  const [showAllTools, setShowAllTools] = useState(false)
  const showTitle = Boolean(server.title && server.title !== server.name)
  const description = (server.description ?? server.instructionsSummary)?.replace(
    /\s+\.\.\.$/,
    ""
  )
  const visibleTools =
    showAllTools || server.tools.length <= INITIAL_VISIBLE_TOOLS
      ? server.tools
      : server.tools.slice(0, INITIAL_VISIBLE_TOOLS)
  const hiddenToolsCount = server.tools.length - visibleTools.length

  if (!server.connected) {
    return (
      <li
        aria-busy={pending || undefined}
        className="flex items-center justify-between gap-4 py-4 first:pt-1 last:pb-1"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-mono text-sm font-medium text-muted-foreground wrap-anywhere">
            {server.name}
          </span>
          <span className="text-xs text-muted-foreground">
            Hidden · not connected
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Allow ${server.name}`}
          onClick={() => onToggle(server.name, true, false)}
        >
          {pending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : null}
          Allow
        </Button>
      </li>
    )
  }

  return (
    <li
      aria-busy={pending || undefined}
      className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1"
    >
      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor={switchId}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer flex-col gap-1",
            pending && "cursor-not-allowed opacity-70"
          )}
        >
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className={cn(
                "font-mono text-sm font-medium wrap-anywhere",
                server.enabled ? "text-foreground" : "text-muted-foreground"
              )}
            >
              {server.name}
            </span>
            {showTitle ? (
              <span className="text-xs text-muted-foreground wrap-anywhere">
                {server.title}
              </span>
            ) : null}
          </span>
          {description ? (
            <span
              id={descriptionId}
              className="line-clamp-2 text-sm leading-relaxed text-muted-foreground wrap-anywhere"
            >
              <InlineCodeText text={description} />
            </span>
          ) : null}
        </label>
        <div className="flex shrink-0 items-center gap-3">
          {pending ? <Spinner aria-hidden="true" /> : null}
          <Switch
            id={switchId}
            checked={server.enabled}
            disabled={pending}
            aria-describedby={description ? descriptionId : undefined}
            onCheckedChange={(checked) => onToggle(server.name, checked, true)}
          />
        </div>
      </div>

      {server.tools.length > 0 ? (
        <details className="group">
          <summary className="inline-flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm px-0.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
            {server.tools.length === 1
              ? "1 tool"
              : `${server.tools.length} tools`}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            <ul
              aria-label={`${server.name} tools`}
              className="divide-y divide-border/60 rounded-md border border-border/60 bg-background/40"
            >
              {visibleTools.map((tool) => (
                <McpToolRow
                  key={tool.name}
                  serverName={server.name}
                  tool={tool}
                />
              ))}
            </ul>
            {server.tools.length > INITIAL_VISIBLE_TOOLS ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-fit text-muted-foreground"
                onClick={() => setShowAllTools((current) => !current)}
              >
                {hiddenToolsCount > 0
                  ? `Show all ${server.tools.length} tools`
                  : "Show fewer"}
              </Button>
            ) : null}
          </div>
        </details>
      ) : null}
    </li>
  )
}

function SkillRow({
  skill,
  pending,
  onToggle,
}: {
  skill: DeviceSkill
  pending: boolean
  onToggle: (name: string, enabled: boolean, connected: boolean) => void
}) {
  const switchId = useId()
  const descriptionId = useId()

  if (!skill.connected) {
    return (
      <li
        aria-busy={pending || undefined}
        className="flex items-center justify-between gap-4 py-4 first:pt-1 last:pb-1"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-mono text-sm font-medium text-muted-foreground wrap-anywhere">
            {skill.name}
          </span>
          <span className="text-xs text-muted-foreground">
            Hidden · not connected
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Allow ${skill.name}`}
          onClick={() => onToggle(skill.name, true, false)}
        >
          {pending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : null}
          Allow
        </Button>
      </li>
    )
  }

  return (
    <li
      aria-busy={pending || undefined}
      className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1"
    >
      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor={switchId}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer flex-col gap-1",
            pending && "cursor-not-allowed opacity-70"
          )}
        >
          <span
            className={cn(
              "font-mono text-sm font-medium wrap-anywhere",
              skill.enabled ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {skill.name}
          </span>
          {skill.description ? (
            <span
              id={descriptionId}
              className="line-clamp-2 text-sm leading-relaxed text-muted-foreground wrap-anywhere"
            >
              <InlineCodeText text={skill.description} />
            </span>
          ) : null}
        </label>
        <div className="flex shrink-0 items-center gap-3">
          {pending ? <Spinner aria-hidden="true" /> : null}
          <Switch
            id={switchId}
            checked={skill.enabled}
            disabled={pending}
            aria-describedby={skill.description ? descriptionId : undefined}
            onCheckedChange={(checked) => onToggle(skill.name, checked, true)}
          />
        </div>
      </div>

      {skill.files.length > 0 ? (
        <details className="group">
          <summary className="inline-flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm px-0.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
            {skill.files.length === 1
              ? "1 file"
              : `${skill.files.length} files`}
          </summary>
          <ul
            aria-label={`${skill.name} files`}
            className="mt-2 divide-y divide-border/60 rounded-md border border-border/60 bg-background/40"
          >
            {skill.files.map((file) => (
              <li
                key={file.path}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2"
              >
                <code className="font-mono text-xs text-foreground wrap-anywhere">
                  {file.path}
                </code>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {formatBytes(file.size)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  )
}

export function DeviceDetailPage({ id, ownerId }: DeviceDetailPageProps) {
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [revokeError, setRevokeError] = useState("")
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = deviceDetailQuery(ownerId, id)
  const {
    data: device,
    error: queryError,
    isPending,
    isFetching,
    refetch,
  } = useQuery({ ...query, refetchOnWindowFocus: "always" })

  const mcpToggle = useCatalogToggle({
    deviceId: id,
    ownerId,
    endpoint: `/api/devices/${encodeURIComponent(id)}/mcp-servers`,
    schema: mcpServerSettingResponse,
    updateCache: updateCachedMcpServer,
    mountedRef,
  })

  const skillToggle = useCatalogToggle({
    deviceId: id,
    ownerId,
    endpoint: `/api/devices/${encodeURIComponent(id)}/skills`,
    schema: skillSettingResponse,
    updateCache: updateCachedSkill,
    mountedRef,
  })

  const revokeMutation = useMutation({
    mutationFn: async ({
      mutationOwnerId,
      mutationDeviceId,
    }: {
      mutationOwnerId: string
      mutationDeviceId: string
    }) => {
      const listQuery = devicesQuery(mutationOwnerId)
      await queryClient.cancelQueries({ queryKey: listQuery.queryKey })
      try {
        await request(
          `/api/devices/${encodeURIComponent(mutationDeviceId)}`,
          emptyResponse,
          { method: "DELETE" }
        )
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.status === 404)) throw cause
      }
      return { mutationOwnerId, mutationDeviceId }
    },
    onSuccess: ({ mutationOwnerId, mutationDeviceId }) => {
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      queryClient.setQueryData<Device[]>(
        devicesQuery(mutationOwnerId).queryKey,
        (current) => current?.filter((item) => item.id !== mutationDeviceId)
      )
      queryClient.removeQueries({
        queryKey: deviceDetailQuery(mutationOwnerId, mutationDeviceId).queryKey,
      })
      void queryClient.invalidateQueries({
        queryKey: devicesQuery(mutationOwnerId).queryKey,
      })
      if (mountedRef.current) {
        setRevokeOpen(false)
        void navigate({ to: "/dashboard" })
      }
    },
    onError: (cause, { mutationOwnerId }) => {
      if (!mountedRef.current) return
      if (
        queryClient.getQueryData(dashboardSessionQuery.queryKey)?.user.id !==
        mutationOwnerId
      ) {
        return
      }
      if (cause instanceof ApiError && cause.status === 401) {
        signInForCurrentPage()
        return
      }
      setRevokeError(errorMessage(cause))
    },
  })

  const revoking = revokeMutation.isPending
  const notFound = queryError instanceof ApiError && queryError.status === 404
  const loading = isPending
  const refreshing = isFetching && !isPending
  const error = queryError && !notFound ? errorMessage(queryError) : ""
  const connectedServers =
    device?.mcpServers.filter((server) => server.connected) ?? []
  const enabledConnectedServerCount = connectedServers.filter(
    (server) => server.enabled
  ).length
  const connectedSkills = device?.skills.filter((skill) => skill.connected) ?? []
  const enabledConnectedSkillCount = connectedSkills.filter(
    (skill) => skill.enabled
  ).length

  function refresh() {
    if (loading || refreshing || revoking) return
    void refetch()
  }

  function handleRevoke() {
    if (revoking) return
    setRevokeError("")
    revokeMutation.mutate({ mutationOwnerId: ownerId, mutationDeviceId: id })
  }

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        leading={
          <Link
            to="/dashboard"
            className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden="true" />
            Back to devices
          </Link>
        }
        title={device?.name ?? "Device details"}
        actions={
          <RefreshButton
            pending={refreshing}
            disabled={loading || revoking}
            onClick={refresh}
          />
        }
      />

      {error ? (
        <ErrorAlert
          message={error}
          onRetry={refresh}
          retryDisabled={refreshing || revoking}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-6">
          <p className="sr-only" role="status">
            Loading device…
          </p>
          <Card aria-hidden="true">
            <CardHeader>
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </CardHeader>
            <CardContent>
              <div className="grid gap-6 sm:grid-cols-2">
                {Array.from({ length: 4 }, (_, index) => (
                  <div key={index} className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-5 w-32 max-w-full" />
                  </div>
                ))}
              </div>
              <div className="mt-6 border-t pt-6">
                <Skeleton className="h-11 w-36" />
              </div>
            </CardContent>
          </Card>
          {Array.from({ length: 2 }, (_, cardIndex) => (
            <Card key={cardIndex} aria-hidden="true">
              <CardHeader>
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-4 w-56 max-w-full" />
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {Array.from({ length: 2 }, (_, index) => (
                  <div
                    key={index}
                    className="flex items-center justify-between gap-4"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <Skeleton className="h-4 w-36 max-w-full" />
                      <Skeleton className="h-3 w-56 max-w-full" />
                    </div>
                    <Skeleton className="h-7 w-12 rounded-full" />
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : error ? null : notFound || !device ? (
        <Card frame="inset">
          <CardHeader>
            <CardTitle>
              <h2>Device not found</h2>
            </CardTitle>
            <CardDescription>
              This device may have been removed or may no longer be available.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/dashboard" className="text-link text-sm">
              Return to devices
            </Link>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card frame="inset">
            <CardHeader>
              <CardTitle>
                <h2>Device information</h2>
              </CardTitle>
              <CardDescription>Details for this paired device.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-6 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Status</dt>
                  <dd>
                    <DeviceConnectionStatus online={device.online} />
                  </dd>
                </div>
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Platform</dt>
                  <dd className="flex items-center gap-2 font-medium wrap-anywhere">
                    <DevicePlatformIcon platform={device.platform} />
                    {devicePlatformLabel(device.platform)}
                  </dd>
                </div>
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Added</dt>
                  <dd className="font-medium">
                    <time dateTime={device.createdAt}>
                      {formatDateTime(device.createdAt)}
                    </time>
                  </dd>
                </div>
                <div className="flex flex-col gap-2">
                  <dt className="text-sm text-muted-foreground">Device ID</dt>
                  <dd className="flex flex-wrap items-center gap-2">
                    <code className="font-mono text-xs wrap-anywhere">
                      {device.id}
                    </code>
                    <CopyButton
                      value={device.id}
                      label="Copy device ID"
                      copiedLabel="ID copied"
                      fallbackLabel="Device ID to copy"
                      size="sm"
                    />
                  </dd>
                </div>
              </dl>
              <div className="mt-6 flex flex-wrap items-center gap-2 border-t pt-6">
                <Link
                  to="/dashboard"
                  search={{ view: "activity", deviceId: id }}
                  className={buttonVariants({ size: "lg" })}
                >
                  View activity
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
                <AlertDialog
                  open={revokeOpen}
                  onOpenChange={(open, details) => {
                    if (revoking) {
                      details.cancel()
                      return
                    }
                    setRevokeOpen(open)
                    setRevokeError("")
                  }}
                >
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="outline"
                        size="lg"
                        className="text-muted-foreground"
                      />
                    }
                    disabled={refreshing || revoking}
                  >
                    Revoke
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Revoke this device?</AlertDialogTitle>
                      <AlertDialogDescription className="wrap-anywhere">
                        {device.name} will lose access to your account. This
                        cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    {revokeError ? (
                      <Alert variant="destructive">
                        <AlertDescription>{revokeError}</AlertDescription>
                      </Alert>
                    ) : null}
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={revoking}>
                        Cancel
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={revoking}
                        onClick={(event) => {
                          event.preventDefault()
                          handleRevoke()
                        }}
                      >
                        {revoking ? (
                          <Spinner
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                        ) : null}
                        {revoking ? "Revoking…" : "Revoke device"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </CardContent>
          </Card>

          <Card frame="inset">
            <CardHeader>
              <CardTitle>
                <h2>MCP servers</h2>
              </CardTitle>
              <CardDescription>
                Choose which servers apps can use.
              </CardDescription>
              {connectedServers.length > 0 ? (
                <CardAction>
                  <Badge variant="secondary">
                    {`${enabledConnectedServerCount} / ${connectedServers.length} on`}
                  </Badge>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="sr-only" role="status" aria-live="polite">
                {mcpToggle.statusMessage}
              </p>

              {mcpToggle.error ? (
                <Alert variant="destructive">
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription>{mcpToggle.error}</AlertDescription>
                </Alert>
              ) : null}

              {device.online && device.mcpCatalogSupported === false ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <BlocksIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>Update Device MCP</EmptyTitle>
                    <EmptyDescription>
                      Update the app on this device to manage MCP servers.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : device.mcpServers.length === 0 ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <BlocksIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>
                      {device.online ? "No MCP servers" : "Device offline"}
                    </EmptyTitle>
                    <EmptyDescription>
                      {device.online
                        ? "Servers from mcp.json appear here automatically."
                        : "Connect this device to view its MCP servers."}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  {!device.online ? (
                    <Alert role="note">
                      <CircleAlertIcon aria-hidden="true" />
                      <AlertDescription>
                        Device offline. Showing saved hidden servers.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <ul
                    aria-label="MCP servers"
                    className="divide-y divide-border/70"
                  >
                    {device.mcpServers.map((server) => (
                      <McpServerRow
                        key={server.name}
                        server={server}
                        pending={mcpToggle.pendingItems.has(server.name)}
                        onToggle={mcpToggle.toggle}
                      />
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>

          <Card frame="inset">
            <CardHeader>
              <CardTitle>
                <h2>Skills</h2>
              </CardTitle>
              <CardDescription>
                Choose which skills apps can use.
              </CardDescription>
              {connectedSkills.length > 0 ? (
                <CardAction>
                  <Badge variant="secondary">
                    {`${enabledConnectedSkillCount} / ${connectedSkills.length} on`}
                  </Badge>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="sr-only" role="status" aria-live="polite">
                {skillToggle.statusMessage}
              </p>

              {skillToggle.error ? (
                <Alert variant="destructive">
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription>{skillToggle.error}</AlertDescription>
                </Alert>
              ) : null}

              {device.online && device.skillCatalogSupported === false ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <SparklesIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>Update Device MCP</EmptyTitle>
                    <EmptyDescription>
                      Update the app on this device to manage skills.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : device.skills.length === 0 ? (
                <Empty className="items-start p-0 text-left">
                  <EmptyHeader className="max-w-none items-start text-left">
                    <EmptyMedia variant="icon" className="mb-0">
                      <SparklesIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>
                      {device.online ? "No skills" : "Device offline"}
                    </EmptyTitle>
                    <EmptyDescription>
                      {device.online ? (
                        <>
                          Place skill folders in{" "}
                          <code className="font-mono text-xs">
                            &lt;configDir&gt;/skills/&lt;name&gt;/SKILL.md
                          </code>
                        </>
                      ) : (
                        "Connect this device to view its skills."
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  {!device.online ? (
                    <Alert role="note">
                      <CircleAlertIcon aria-hidden="true" />
                      <AlertDescription>
                        Device offline. Showing saved hidden skills.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <ul
                    aria-label="Skills"
                    className="divide-y divide-border/70"
                  >
                    {device.skills.map((skill) => (
                      <SkillRow
                        key={skill.name}
                        skill={skill}
                        pending={skillToggle.pendingItems.has(skill.name)}
                        onToggle={skillToggle.toggle}
                      />
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  )
}
