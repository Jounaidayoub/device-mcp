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

export function DeviceConnectionStatus({ online }: { online: boolean }) {
  return (
    <span
      className={
        online ? "text-sm text-success" : "text-sm text-muted-foreground"
      }
    >
      {online ? "Online" : "Offline"}
    </span>
  )
}
