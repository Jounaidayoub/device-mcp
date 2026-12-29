import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useState } from "react"

import { SetupStepConnector } from "@/components/artwork"
import { CopyButton, ErrorAlert, PageHeader } from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { buttonVariants } from "@/components/ui/button"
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
import { gatewayOriginFromMcpEndpoint } from "@/lib/format"
import { resourceMetadata } from "@/lib/schemas"

export function SetupPage() {
  const [copyStatus, setCopyStatus] = useState("")
  const setupQuery = useQuery({
    queryKey: ["setup-resource-metadata"],
    queryFn: ({ signal }) =>
      request("/.well-known/oauth-protected-resource/mcp", resourceMetadata, {
        signal,
      }),
    retry: false,
  })
  const endpoint = setupQuery.data?.resource.href ?? ""
  const gatewayUrl = endpoint ? gatewayOriginFromMcpEndpoint(endpoint) : ""
  const error = setupQuery.error ? errorMessage(setupQuery.error) : ""

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Connect your agent"
        art="setup"
        description="Add this hosted MCP address to an MCP-compatible client, then connect a device to make its tools available."
      />

      {error && (
        <ErrorAlert
          message={error}
          onRetry={() => void setupQuery.refetch()}
          retryDisabled={setupQuery.isFetching}
        />
      )}

      <div className="flex flex-col">
        <Card frame="inset">
          <CardHeader>
            <CardTitle>
              <h2>1. Add the MCP address to your client</h2>
            </CardTitle>
            <CardDescription>
              In your agent client, add a remote MCP server and use this
              address.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            {endpoint ? (
              <div className="flex w-full flex-wrap items-start gap-2 sm:flex-nowrap sm:items-stretch">
                <code className="block w-full min-w-0 grow rounded-md border bg-muted px-3 py-2 text-sm wrap-anywhere">
                  {endpoint}
                </code>
                <CopyButton
                  value={endpoint}
                  label="Copy address"
                  fallbackLabel="MCP address to copy"
                  onStatus={(ok) =>
                    setCopyStatus(
                      ok
                        ? "MCP address copied."
                        : "Could not copy automatically. Select and copy the address shown above."
                    )
                  }
                />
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
              aria-hidden={copyStatus ? undefined : true}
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

        <SetupStepConnector />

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
              {gatewayUrl && ` --gateway-url ${gatewayUrl}`}
            </code>
            <p className="text-sm text-muted-foreground">
              The CLI prints a one-time code and a link. Open the link (or use
              this site’s pair page), sign in if asked, and approve only the
              code shown by your CLI. The background service keeps the device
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
            <Link to="/device" className={buttonVariants()}>
              Pair a device
            </Link>
            <Link
              to="/dashboard"
              search={{}}
              className={buttonVariants({ variant: "outline" })}
            >
              View devices
            </Link>
          </CardFooter>
        </Card>
      </div>
    </section>
  )
}
