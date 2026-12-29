import {
  LayoutGridIcon,
  LaptopMinimalIcon,
  MonitorIcon,
  TerminalIcon,
} from "lucide-react"

export function devicePlatformLabel(platform: string): string {
  const normalized = platform.trim().toLowerCase()

  if (["win32", "windows", "win"].includes(normalized)) return "Windows"
  if (["darwin", "mac", "macos", "osx"].includes(normalized)) return "macOS"
  if (normalized === "linux") return "Linux"
  if (!platform.trim()) return "Unknown platform"

  return platform.trim()
}

export function DevicePlatformIcon({ platform }: { platform: string }) {
  const normalized = platform.trim().toLowerCase()
  const Icon = ["win32", "windows", "win"].includes(normalized)
    ? LayoutGridIcon
    : ["darwin", "mac", "macos", "osx"].includes(normalized)
      ? LaptopMinimalIcon
      : normalized === "linux"
        ? TerminalIcon
        : MonitorIcon

  return <Icon aria-hidden="true" className="size-5 shrink-0" />
}

export function DeviceConnectionStatus({
  online,
  size = "default",
}: {
  online: boolean
  size?: "sm" | "default"
}) {
  return (
    <span
      className={
        online
          ? `inline-flex items-center gap-1.5 text-success ${size === "sm" ? "text-xs" : "text-sm"}`
          : `inline-flex items-center gap-1.5 text-muted-foreground ${size === "sm" ? "text-xs" : "text-sm"}`
      }
    >
      <span
        aria-hidden="true"
        className={
          online
            ? "artwork-pulse-dot size-1.5 shrink-0 rounded-full bg-current shadow-[0_0_8px_var(--success)]"
            : "size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
        }
      />
      {online ? "Online" : "Offline"}
    </span>
  )
}
