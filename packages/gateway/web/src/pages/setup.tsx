import { Link } from "@tanstack/react-router"
import { ArrowRightIcon, InfoIcon } from "lucide-react"
import { useState } from "react"

import {
  CopyableValue,
  GatewayValue,
  PlatformPicker,
  platformTerminal,
  suggestedPlatform,
} from "@/components/device-setup"
import { PageHeader } from "@/components/page-chrome"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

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
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Add a device"
        description="Install Device MCP on the computer you want to use, pair it with your account, then connect an app to use its tools."
        actions={
          <Link
            to="/device"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            I already have a code
          </Link>
        }
      />

      <ol className="grid gap-4 md:grid-cols-2">
        <li className="min-w-0">
          <Card frame="inset" className="h-full">
            <CardHeader>
              <CardTitle>
                <h2>1. Install Device MCP</h2>
              </CardTitle>
              <CardDescription>
                Choose the operating system of the computer you want to pair.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <PlatformPicker platform={platform} onChange={setPlatform} />
              {installersPublished ? (
                <>
                  <p className="text-muted-foreground">
                    Open {terminal} on that computer and run this command.
                    {platform === "windows"
                      ? " The installer supports Windows x64."
                      : " The installer supports x64 and ARM64."}
                  </p>
                  <CopyableValue
                    value={installCommand}
                    label="install command"
                  />
                </>
              ) : (
                <Alert role="note">
                  <InfoIcon aria-hidden="true" />
                  <AlertTitle>
                    Public installers are not available yet
                  </AlertTitle>
                  <AlertDescription>
                    If Device MCP is already installed, continue to the next
                    step.
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>
        </li>

        <li className="min-w-0">
          <Card className="h-full">
            <CardHeader>
              <CardTitle>
                <h2>2. Pair your device</h2>
              </CardTitle>
              <CardDescription>
                Once Device MCP is installed, open {terminal} on the device and
                run this command.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <GatewayValue platform={platform} />
              <p className="text-muted-foreground">
                The terminal shows a link and a one-time code. Open the link or
                enter the code here. Approve it only if it matches the one in
                your terminal.
              </p>
              {installersPublished && (
                <p className="text-muted-foreground">
                  If the command isn’t found, reopen {terminal}. If the
                  installer printed a full executable path, use it in place of{" "}
                  <code>device-mcp</code>.
                </p>
              )}
            </CardContent>
            <CardFooter className="mt-auto">
              <Link to="/device" className={buttonVariants()}>
                Enter pairing code
                <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
              </Link>
            </CardFooter>
          </Card>
        </li>

        <li className="min-w-0 md:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>3. Connect an app</h2>
              </CardTitle>
              <CardDescription>
                Once your device shows as online in Devices, choose an app and
                follow its instructions to start using your device’s tools.
              </CardDescription>
            </CardHeader>
            <CardFooter className="flex-wrap gap-2">
              <Link
                to="/dashboard"
                search={{ view: "clients" }}
                hash="connect-an-app"
                className={buttonVariants({ variant: "outline" })}
              >
                Choose an app
              </Link>
              <Link
                to="/dashboard"
                className={buttonVariants({ variant: "ghost" })}
              >
                View devices
              </Link>
            </CardFooter>
          </Card>
        </li>
      </ol>

      <Card size="sm">
        <CardHeader>
          <CardTitle>
            <h2>MCP endpoint</h2>
          </CardTitle>
          <CardDescription>
            Use this address if your app asks for a remote MCP server URL.
            Approve the app’s access when it opens the sign-in page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <GatewayValue showRetry={false} />
        </CardContent>
      </Card>
    </section>
  )
}
