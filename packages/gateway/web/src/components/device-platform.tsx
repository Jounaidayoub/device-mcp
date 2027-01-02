import { MonitorIcon } from "lucide-react"

import appleLogo from "@/assets/devicon/apple.svg?no-inline"
import linuxLogo from "@/assets/devicon/linux.svg?no-inline"
import windowsLogo from "@/assets/devicon/windows11.svg?no-inline"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

const platformLogos = new Map([
  ["Windows", windowsLogo],
  ["Linux", linuxLogo],
  ["macOS", appleLogo],
])

export function devicePlatformLabel(platform: string): string {
  const normalized = platform.trim().toLowerCase()

  if (["win32", "windows", "win"].includes(normalized)) return "Windows"
  if (["darwin", "mac", "macos", "osx"].includes(normalized)) return "macOS"
  if (normalized === "linux") return "Linux"
  if (!platform.trim()) return "Unknown platform"

  return platform.trim()
}

export function DevicePlatformIcon({
  platform,
  className,
}: {
  platform: string
  className?: string
}) {
  const logo = platformLogos.get(devicePlatformLabel(platform))
  const iconClassName = cn("size-4 shrink-0", className)

  if (!logo) {
    return <MonitorIcon aria-hidden="true" className={iconClassName} />
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-current mask-contain mask-center mask-no-repeat",
        iconClassName
      )}
      style={{ maskImage: `url("${logo}")` }}
    />
  )
}

export function DeviceConnectionStatus({
  online,
  size = "default",
}: {
  online: boolean
  size?: "sm" | "default"
}) {
  return (
    <Badge
      variant={online ? "success" : "secondary"}
      className={cn("gap-1.5", size === "sm" && "h-5 px-1.5 text-[11px]")}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          online ? "bg-success" : "bg-muted-foreground"
        )}
      />
      {online ? "Online" : "Offline"}
    </Badge>
  )
}
