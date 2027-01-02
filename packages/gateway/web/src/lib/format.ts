const mediumDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
})

const shortDateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

const detailedDateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
})

export function formatDate(value: string | number | Date): string {
  return mediumDateFormat.format(new Date(value))
}

export function formatDateTime(value: string | number | Date): string {
  return shortDateTimeFormat.format(new Date(value))
}

export function formatDetailedDateTime(value: string | number | Date): string {
  return detailedDateTimeFormat.format(new Date(value))
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${milliseconds} ms`
  return `${(milliseconds / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} s`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) {
    return `${kb.toLocaleString(undefined, { maximumFractionDigits: kb < 10 ? 1 : 0 })} KB`
  }
  const mb = kb / 1024
  return `${mb.toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`
}

export function gatewayOriginFromMcpEndpoint(endpoint: string): string {
  const parsed = new URL(endpoint)
  parsed.pathname = parsed.pathname.replace(/\/mcp$/, "") || "/"
  parsed.search = ""
  parsed.hash = ""
  return parsed.pathname === "/"
    ? parsed.origin
    : `${parsed.origin}${parsed.pathname}`
}
