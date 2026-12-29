import { useQuery } from "@tanstack/react-query"
import { useId } from "react"

import { DevicePlatformIcon } from "@/components/device-platform"
import { CopyButton, ErrorAlert } from "@/components/page-chrome"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage } from "@/lib/api"
import { gatewayOriginFromMcpEndpoint } from "@/lib/format"
import { resourceQuery } from "@/lib/resource-query"

const platforms = {
  windows: { label: "Windows", terminal: "PowerShell" },
  linux: { label: "Linux", terminal: "Terminal" },
  macos: { label: "macOS", terminal: "Terminal" },
} as const

export type SetupPlatform = keyof typeof platforms

export function suggestedPlatform(): SetupPlatform {
  const agent = navigator.userAgent
  if (agent.includes("Windows")) return "windows"
  if (agent.includes("Macintosh")) return "macos"
  return "linux"
}

export function platformTerminal(platform: SetupPlatform) {
  return platforms[platform].terminal
}

export function PlatformPicker({
  platform,
  onChange,
}: {
  platform: SetupPlatform
  onChange: (platform: SetupPlatform) => void
}) {
  const id = useId()

  return (
    <FieldSet className="min-w-0">
      <FieldLegend variant="label">Operating system</FieldLegend>
      <div className="grid grid-cols-3 gap-2">
        {(Object.keys(platforms) as SetupPlatform[]).map((value) => (
          <label
            key={value}
            className="flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-input bg-control px-1 py-2 text-center text-sm leading-tight text-muted-foreground hover:border-ring/70 has-checked:border-action-edge has-checked:bg-action has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring sm:flex-row sm:gap-2"
          >
            <input
              type="radio"
              name={id}
              value={value}
              className="sr-only"
              checked={platform === value}
              onChange={() => onChange(value)}
            />
            <DevicePlatformIcon platform={value} />
            {platforms[value].label}
          </label>
        ))}
      </div>
    </FieldSet>
  )
}

export function CopyableValue({
  value,
  label,
}: {
  value: string
  label: string
}) {
  return (
    <div className="@container min-w-0 rounded-lg border bg-muted p-2.5">
      <div className="flex flex-col items-start gap-2 @lg:flex-row @lg:flex-wrap @lg:items-center">
        <code className="block max-w-full min-w-0 px-0.5 text-sm wrap-anywhere @lg:flex-1">
          {value}
        </code>
        <CopyButton
          key={value}
          value={value}
          label={`Copy ${label}`}
          fallbackLabel={`${label} to copy`}
          size="sm"
        />
      </div>
    </div>
  )
}

export function GatewayValue({
  platform,
  source = false,
}: {
  platform?: SetupPlatform
  source?: boolean
}) {
  const metadata = useQuery(resourceQuery)
  const label = platform ? "command" : "MCP address"

  if (metadata.error) {
    return (
      <ErrorAlert
        message={`Could not load the ${label}. ${errorMessage(metadata.error)}`}
        onRetry={() => void metadata.refetch()}
        retryDisabled={metadata.isFetching}
      />
    )
  }

  if (!metadata.data) {
    return (
      <div role="status">
        <span className="sr-only">Loading {label}…</span>
        <Skeleton aria-hidden="true" className="h-10 w-full" />
      </div>
    )
  }

  const endpoint = metadata.data.resource.href
  if (!platform) return <CopyableValue value={endpoint} label={label} />

  const gateway = gatewayOriginFromMcpEndpoint(endpoint)
  const quotedGateway =
    platform === "windows"
      ? gateway.replaceAll("'", "''")
      : gateway.replaceAll("'", "'\"'\"'")
  const cli = source ? "node packages/cli/dist/index.js" : "device-mcp"
  return (
    <CopyableValue
      value={`${cli} connect --gateway-url '${quotedGateway}'`}
      label={label}
    />
  )
}
