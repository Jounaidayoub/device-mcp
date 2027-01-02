import { useQuery } from "@tanstack/react-query"

import { DevicePlatformIcon } from "@/components/device-platform"
import { CopyableField, ErrorAlert } from "@/components/page-chrome"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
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
  return (
    <FieldSet className="min-w-0">
      <FieldLegend variant="label">Operating system</FieldLegend>
      <ToggleGroup
        variant="outline"
        spacing={2}
        className="w-full"
        value={[platform]}
        onValueChange={(values) => {
          const next = values[0]
          if (next === "macos" || next === "linux" || next === "windows") {
            onChange(next)
          }
        }}
      >
        {(Object.keys(platforms) as SetupPlatform[]).map((value) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="h-auto min-h-12 flex-1 flex-col gap-1 px-2 py-2 text-muted-foreground aria-pressed:border-ring aria-pressed:bg-muted aria-pressed:text-foreground sm:flex-row sm:gap-2"
          >
            <DevicePlatformIcon platform={value} className="size-5" />
            <span>{platforms[value].label}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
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
    <CopyableField
      key={value}
      value={value}
      label="Copy"
      fallbackLabel={`${label} to copy`}
    />
  )
}

export function GatewayValue({ platform }: { platform?: SetupPlatform }) {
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
  return (
    <CopyableValue
      value={`device-mcp connect --gateway-url '${quotedGateway}'`}
      label={label}
    />
  )
}
