import { useQuery } from "@tanstack/react-query"
import { useId } from "react"

import { CopyButton, ErrorAlert } from "@/components/page-chrome"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage } from "@/lib/api"
import { gatewayOriginFromMcpEndpoint } from "@/lib/format"
import { resourceQuery } from "@/lib/resource-query"

const platforms = {
  linux: { label: "Linux", terminal: "Terminal" },
  windows: { label: "Windows", terminal: "PowerShell" },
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
    <Field>
      <FieldLabel htmlFor={id}>Operating system</FieldLabel>
      <NativeSelect
        id={id}
        value={platform}
        onChange={(event) => onChange(event.target.value as SetupPlatform)}
      >
        {Object.entries(platforms).map(([value, { label }]) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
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
    <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:flex-wrap">
      <code className="block w-full min-w-0 rounded-md border bg-muted px-3 py-2 wrap-anywhere sm:w-auto sm:flex-1">
        {value}
      </code>
      <CopyButton
        key={value}
        value={value}
        label={`Copy ${label}`}
        fallbackLabel={`${label} to copy`}
      />
    </div>
  )
}

export function GatewayValue({
  platform,
  showRetry = true,
}: {
  platform?: SetupPlatform
  showRetry?: boolean
}) {
  const metadata = useQuery(resourceQuery)
  const label = platform ? "command" : "MCP address"

  if (metadata.error) {
    if (!showRetry) {
      return (
        <p className="text-muted-foreground">
          The MCP address is unavailable. Retry in the pairing step above.
        </p>
      )
    }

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
