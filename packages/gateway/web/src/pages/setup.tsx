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

const installerBase =
  "https://github.com/Jounaidayoub/device-mcp/releases/latest/download"
const installersPublished =
  import.meta.env.VITE_DEVICE_INSTALLERS_PUBLISHED === "true"

export function SetupPage() {
  const [platform, setPlatform] = useState(suggestedPlatform)
  const terminal = platformTerminal(platform)
  const installCommand =
    platform === "windows"
      ? `irm '${installerBase}/install.ps1' | iex`
      : `curl -fsSL '${installerBase}/install.sh' | bash`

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
              <h3 className="font-medium">1. Install Device MCP</h3>
              {installersPublished ? (
                <>
                  <p className="text-muted-foreground">Run in {terminal}.</p>
                  <CopyableValue
                    value={installCommand}
                    label="install command"
                  />
                  <details>
                    <summary className="text-link w-fit cursor-pointer">
                      Install help
                    </summary>
                    <p className="pt-2 text-muted-foreground">
                      {platform === "windows"
                        ? "Supports Windows x64."
                        : "Supports x64 and ARM64."}{" "}
                      If the command isn’t found after installing, reopen{" "}
                      {terminal} or use the executable path from the installer.
                    </p>
                  </details>
                </>
              ) : (
                <p className="text-muted-foreground">
                  <a
                    className="text-link"
                    href="https://github.com/Jounaidayoub/device-mcp/blob/main/docs/installation.md#source-cli"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Build from source on GitHub
                  </a>{" "}
                  with Git, Node.js 26 and pnpm 12.18.0.
                </p>
              )}
            </div>

            <Separator />

            <div className="flex flex-col items-start gap-2">
              <h3 className="font-medium">2. Pair the device</h3>
              <p className="text-muted-foreground">
                Run in {terminal}
                {!installersPublished && " from the repository folder"}, then
                open the link it prints.
              </p>
              <div className="w-full">
                <GatewayValue
                  platform={platform}
                  source={!installersPublished}
                />
              </div>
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
