import { useEffect, useState } from "react"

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
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, request } from "@/lib/api"
import { resourceMetadata } from "@/lib/schemas"

export function SetupPage() {
  const [endpoint, setEndpoint] = useState("")
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [copyStatus, setCopyStatus] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    request("/.well-known/oauth-protected-resource/mcp", resourceMetadata, {
      signal: controller.signal,
    })
      .then(({ resource }) => {
        if (controller.signal.aborted) return
        setEndpoint(resource.href)
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorMessage(cause))
      })
    return () => controller.abort()
  }, [attempt])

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
        <h1 className="workspace-title">Connect your agent</h1>
        <p className="text-sm text-muted-foreground">
          Add this hosted MCP address to an MCP-compatible client, then connect
          a device to make its tools available.
        </p>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>
            <p>{error}</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setError("")
                setAttempt((current) => current + 1)
              }}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Card frame="inset">
        <CardHeader>
          <CardTitle>
            <h2>1. Add the MCP address to your client</h2>
          </CardTitle>
          <CardDescription>
            In your agent client, add a remote MCP server and use this address.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          {endpoint ? (
            <div className="flex w-full flex-col items-start gap-2 sm:flex-row sm:items-stretch">
              <code className="block w-full min-w-0 grow rounded-md border bg-muted px-3 py-2 text-sm wrap-anywhere">
                {endpoint}
              </code>
              <Button
                type="button"
                variant="outline"
                onClick={() => void copyEndpoint()}
              >
                Copy address
              </Button>
            </div>
          ) : (
            !error && (
              <>
                <p role="status" className="sr-only">
                  Loading MCP address…
                </p>
                <div
                  aria-hidden="true"
                  className="flex w-full flex-col gap-2 sm:flex-row"
                >
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-9 w-28 shrink-0 sm:h-10" />
                </div>
              </>
            )
          )}
          <p
            className="text-sm text-muted-foreground empty:sr-only"
            role="status"
          >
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
            On the computer you want to connect, run the Device MCP CLI.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <code className="block w-full rounded-md border bg-muted px-3 py-2 text-sm wrap-anywhere">
            device-mcp connect
            {endpoint && ` --gateway-url ${endpoint.slice(0, -4)}`}
          </code>
          <p className="text-sm text-muted-foreground">
            The CLI prints a one-time code and a link. Open the link (or use
            this site’s pair page), sign in if asked, and approve only the code
            shown by your CLI. The background service keeps the device
            connected.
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
          <a
            href="/dashboard"
            className={buttonVariants({ variant: "outline" })}
          >
            View devices
          </a>
        </CardFooter>
      </Card>
    </section>
  )
}
