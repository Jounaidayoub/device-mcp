import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowRightIcon, ChevronRightIcon } from "lucide-react"
import { useState } from "react"

import {
  CopyableValue,
  GatewayValue,
  PlatformPicker,
  platformTerminal,
  suggestedPlatform,
} from "@/components/device-setup"
import { PageHeader } from "@/components/page-chrome"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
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
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link to="/device" />}
          >
            I already have a code
          </Button>
        }
      />

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <h2
              data-slot="card-title"
              className="font-heading text-base leading-snug font-semibold tracking-tight text-foreground"
            >
              On the computer you want to connect
            </h2>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <PlatformPicker platform={platform} onChange={setPlatform} />

            <div className="flex flex-col gap-2.5">
              <h3 className="text-sm font-medium text-foreground">
                Install and connect
              </h3>
              <p className="text-sm text-muted-foreground">
                Run in {terminal}. On a fresh interactive install, choose
                whether to connect now; the installer opens the browser
                authorization flow for you.
              </p>
              <CopyableValue value={installCommand} label="install command" />
              {platform === "windows" ? (
                <a
                  href={`${installerBase}/device-mcp-windows-x64.exe`}
                  className="text-link w-fit text-sm"
                >
                  Or download and open the Windows x64 app
                </a>
              ) : (
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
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

            <div className="flex flex-col items-start gap-2.5">
              <h3 className="text-sm font-medium text-foreground">
                Approve the connection
              </h3>
              <p className="text-sm text-muted-foreground">
                Open the link printed in the terminal and approve the matching
                code. Declining the installer prompt leaves Device MCP
                installed; you can connect later with{" "}
                <code className="rounded border border-border/70 bg-code-bg px-1.5 py-0.5 font-mono text-xs text-foreground">
                  device-mcp connect
                </code>
                .
              </p>
              <Button
                className="mt-1"
                nativeButton={false}
                render={<Link to="/device" />}
              >
                Enter pairing code
                <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <h2
              data-slot="card-title"
              className="font-heading text-base leading-snug font-semibold tracking-tight text-foreground"
            >
              Next: Connect an app
            </h2>
            <CardDescription>
              Once your device is online, choose where to use its tools.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-4">
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <Link
                  to="/dashboard"
                  search={{ view: "clients" }}
                  hash="connect-an-app"
                />
              }
            >
              Open Apps
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
            <Separator />
            <Collapsible className="w-full">
              <CollapsibleTrigger className="group inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                MCP endpoint
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-3">
                <GatewayValue />
              </CollapsibleContent>
            </Collapsible>
          </CardContent>
        </Card>
      </div>
    </section>
  )
}
