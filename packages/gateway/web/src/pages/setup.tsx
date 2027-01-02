import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowRightIcon } from "lucide-react"
import { useState } from "react"

import {
  CopyableValue,
  GatewayValue,
  PlatformPicker,
  platformTerminal,
  suggestedPlatform,
} from "@/components/device-setup"
import { PageHeader } from "@/components/page-chrome"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { gatewayOriginFromMcpEndpoint } from "@/lib/format"
import { resourceQuery } from "@/lib/resource-query"

const installerBase =
  "https://github.com/Jounaidayoub/device-mcp/releases/latest/download"

export function SetupPage() {
  const [platform, setPlatform] = useState(suggestedPlatform)
  const metadata = useQuery(resourceQuery)
  const gatewayOrigin = metadata.data
    ? gatewayOriginFromMcpEndpoint(metadata.data.resource.href)
    : location.origin
  const terminal = platformTerminal(platform)
  const installCommand =
    platform === "windows"
      ? `irm ${gatewayOrigin}/install.ps1 | iex`
      : `curl -fsSL ${gatewayOrigin}/install.sh | bash`
  const target = platform === "macos" ? "darwin" : "linux"

  return (
    <section className="flex flex-col gap-5">
      <PageHeader
        title="Add a device"
        actions={
          <Link to="/device" className={buttonVariants({ variant: "outline" })}>
            I already have a code
          </Link>
        }
      />

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card frame="inset">
          <CardHeader>
            <CardTitle>
              <h2>On the computer you want to connect</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <PlatformPicker platform={platform} onChange={setPlatform} />

            <div className="flex flex-col gap-2">
              <h3 className="font-medium">Install and connect</h3>
              <p className="text-muted-foreground">
                Run in {terminal}. On a fresh interactive install, choose
                whether to connect now; the installer opens the browser
                authorization flow for you.
              </p>
              <CopyableValue value={installCommand} label="install command" />
              {platform === "windows" ? (
                <a
                  href={`${installerBase}/device-mcp-windows-x64.exe`}
                  className="text-link w-fit"
                >
                  Or download and open the Windows x64 app
                </a>
              ) : (
                <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                  Or download the binary:
                  {["x64", "arm64"].map((arch) => (
                    <a
                      key={arch}
                      className="text-link"
                      href={`${installerBase}/device-mcp-${target}-${arch}.tar.gz`}
                    >
                      {arch === "arm64"
                        ? platform === "macos"
                          ? "Apple Silicon"
                          : "ARM64"
                        : platform === "macos"
                          ? "Intel"
                          : "x64"}
                    </a>
                  ))}
                </p>
              )}
            </div>

            <Separator />

            <div className="flex flex-col items-start gap-2">
              <h3 className="font-medium">Approve the connection</h3>
              <p className="text-muted-foreground">
                Open the link printed in the terminal and approve the matching
                code. Declining the installer prompt leaves Device MCP
                installed; you can connect later with{" "}
                <code>device-mcp connect</code>.
              </p>
              <Link
                to="/device"
                className={buttonVariants({ className: "mt-1" })}
              >
                Enter pairing code
                <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
              </Link>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Next: Connect an app</h2>
            </CardTitle>
            <CardDescription>
              Once your device is online, choose where to use its tools.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            <Link
              to="/dashboard"
              search={{ view: "clients" }}
              hash="connect-an-app"
              className={buttonVariants({ variant: "outline" })}
            >
              Open Apps
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
            </Link>
            <details className="w-full">
              <summary className="text-link w-fit cursor-pointer">
                MCP endpoint
              </summary>
              <div className="pt-2">
                <GatewayValue />
              </div>
            </details>
          </CardContent>
        </Card>
      </div>
    </section>
  )
}
