import { useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export function SetupPage() {
  const endpoint = `${window.location.origin}/mcp`
  const [copyStatus, setCopyStatus] = useState("")

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(endpoint)
      setCopyStatus("MCP address copied.")
    } catch {
      setCopyStatus(
        "Could not copy automatically. Select and copy the address shown above."
      )
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Connect your agent
        </h1>
        <p className="text-sm text-muted-foreground">
          Add this hosted MCP address to an MCP-compatible client, then connect
          a device to make its tools available.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>1. Add the MCP address to your client</h2>
          </CardTitle>
          <CardDescription>
            In your agent client, add a remote MCP server and use this address.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <code className="block w-full overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
            {endpoint}
          </code>
          <Button type="button" variant="outline" onClick={() => void copyEndpoint()}>
            Copy address
          </Button>
          <p className="text-sm text-muted-foreground" role="status">
            {copyStatus}
          </p>
          <p className="text-sm text-muted-foreground">
            When the client asks to authorize access, sign in and approve the
            request in the browser. This is the client’s OAuth sign-in; it is
            separate from pairing a device.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>2. Connect a device</h2>
          </CardTitle>
          <CardDescription>
            On the computer you want to connect, run the Device MCP CLI and
            leave it running.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <code className="block w-full overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
            device-mcp run --gateway-url {window.location.origin}
          </code>
          <p className="text-sm text-muted-foreground">
            The CLI prints a one-time code and a link. Open the link (or use
            this site’s pair page), sign in if asked, and approve only the code
            shown by your CLI. Keep the CLI open to stay connected.
          </p>
          <Alert>
            <AlertDescription>
              This screen does not install the CLI. Run the command in a
              terminal where <code>device-mcp</code> is already available.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-3">
          <a href="/device" className={buttonVariants()}>
            Pair a device
          </a>
          <a href="/dashboard" className={buttonVariants({ variant: "outline" })}>
            View devices
          </a>
        </CardFooter>
      </Card>
    </section>
  )
}
