import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useState } from "react"

import { CopyButton, ErrorAlert } from "@/components/page-chrome"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { request } from "@/lib/api"
import { resourceMetadata } from "@/lib/schemas"

const verificationPrompt =
  "Use Device MCP’s codemode tool to list my paired devices and tell me which are online. For online devices, look up the available tool names. Only list devices and discover tools; don’t run any device tools."

const recipes = [
  {
    name: "Claude",
    note: "On Team or Enterprise, an Owner or permitted Enterprise role adds the connector first.",
    steps: [
      "Open the Connectors directory, choose Add, then Add custom connector.",
      "Paste the URL above. Choose OAuth or Sign in now. If asked how Claude should register, choose Automatic registration (DCR) or Register automatically.",
      "Choose Add, then Connect if shown, and sign in to Device MCP.",
    ],
    docs: "https://claude.com/docs/connectors/custom/add-unlisted",
    docsLabel: "Claude custom connector setup",
  },
  {
    name: "ChatGPT",
    note: "Use ChatGPT on the web. Your workspace must allow custom MCP plugins.",
    steps: [
      "Open Plugins, select the plus button, then Add custom MCP server.",
      "Name it Device MCP, paste the URL under Connection, and choose OAuth. Use dynamic client registration if asked.",
      "Review the warning and choose Create as a plugin. Install it, then type @ in your conversation to select it. Complete sign-in when prompted.",
    ],
    docs: "https://developers.openai.com/api/docs/guides/custom-mcp-server",
    docsLabel: "ChatGPT custom MCP server setup",
  },
  {
    name: "VS Code",
    note: "Enable AI features and select Copilot as your session target in VS Code.",
    steps: [
      "Open the Command Palette and run MCP: Add Server.",
      "Choose HTTP, paste the URL above, and enter a server ID such as device-mcp. Choose where to save it.",
      "Review any trust prompts and complete browser sign-in when VS Code asks.",
    ],
    docs: "https://code.visualstudio.com/docs/agent-customization/mcp-servers",
    docsLabel: "VS Code MCP setup",
  },
  {
    name: "OpenCode",
    note: "These steps use the OpenCode V2 terminal interface.",
    steps: [
      "Run the command below with MCP_SERVER_URL replaced by the URL you copied.",
      "Run opencode mcp list. If it shows that authentication is needed, enter /mcps in OpenCode, select device-mcp, and sign in.",
    ],
    example: 'opencode mcp add device-mcp --global --url "MCP_SERVER_URL"',
    docs: "https://opencode.ai/docs/mcp-servers",
    docsLabel: "OpenCode V2 MCP setup",
  },
  {
    name: "Other MCP client",
    note: "Your app needs support for custom remote MCP servers with OAuth and tool calls.",
    steps: [
      "Add a remote MCP server named Device MCP and paste the URL above.",
      "Choose Streamable HTTP for the transport and OAuth for authentication. The client should discover OAuth settings and register automatically.",
      "Start the connection, sign in to the account you used to pair your devices, and review the access request.",
    ],
    docs: "https://modelcontextprotocol.io/specification/latest/basic/authorization",
    docsLabel: "MCP authorization specification",
  },
]

export function ConnectApp() {
  const [selectedApp, setSelectedApp] = useState(recipes[0].name)
  const recipe = recipes.find(({ name }) => name === selectedApp) ?? recipes[0]
  const metadataQuery = useQuery({
    queryKey: ["setup-resource-metadata"],
    queryFn: ({ signal }) =>
      request("/.well-known/oauth-protected-resource/mcp", resourceMetadata, {
        signal,
      }),
  })
  const resource = metadataQuery.data?.resource.href

  return (
    <section id="connect-an-app" aria-labelledby="connect-an-app-heading">
      <Card>
        <CardHeader>
          <h2
            id="connect-an-app-heading"
            className="font-heading text-lg font-medium"
          >
            Connect an app
          </h2>
          <CardDescription>
            Add Device MCP in your app, approve access in your browser, then try
            a read-only check.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <Alert role="note">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertTitle>Only authorize apps you trust</AlertTitle>
            <AlertDescription>
              An authorized app can run the tools exposed by your online
              devices. Depending on the tools, it may be able to read or change
              files and run commands.
            </AlertDescription>
          </Alert>

          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="font-medium">1. Copy the MCP server URL</h3>
            {resource ? (
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <code className="min-w-0 basis-full rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs wrap-anywhere sm:flex-1">
                  {resource}
                </code>
                <CopyButton
                  value={resource}
                  label="Copy URL"
                  copiedLabel="URL copied"
                  fallbackLabel="MCP server URL to copy"
                />
              </div>
            ) : metadataQuery.isPending ? (
              <>
                <span className="sr-only" role="status">
                  Loading the MCP server URL…
                </span>
                <Skeleton aria-hidden="true" className="h-9 w-full" />
              </>
            ) : (
              <ErrorAlert
                message="Could not load the MCP server URL from the gateway."
                onRetry={() => void metadataQuery.refetch()}
                retryDisabled={metadataQuery.isFetching}
              />
            )}
          </div>

          <Separator />

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col items-start gap-3">
              <h3 className="font-medium">2. Add the server in your app</h3>
              <div className="flex w-full flex-col gap-1.5">
                <Label htmlFor="mcp-app">Your app</Label>
                <NativeSelect
                  id="mcp-app"
                  className="w-full sm:max-w-72"
                  value={selectedApp}
                  onChange={(event) =>
                    setSelectedApp(event.currentTarget.value)
                  }
                >
                  {recipes.map(({ name }) => (
                    <NativeSelectOption key={name} value={name}>
                      {name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <p className="text-sm text-muted-foreground">{recipe.note}</p>
              <ol className="flex list-decimal flex-col gap-2 pl-5">
                {recipe.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {recipe.example && (
                <code className="w-full rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs wrap-anywhere">
                  {recipe.example}
                </code>
              )}
              <a
                href={recipe.docs}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-sm text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {recipe.docsLabel}
                <ArrowUpRightIcon
                  className="size-3.5 shrink-0"
                  aria-hidden="true"
                />
              </a>
            </div>

            <div className="flex min-w-0 flex-col items-start gap-3">
              <h3 className="font-medium">3. Try it in your app</h3>
              <p className="text-sm text-muted-foreground">
                Enable Device MCP in the conversation if your app asks. Paste
                this prompt to check what the app can see.
              </p>
              <p className="rounded-lg border bg-muted/50 px-3 py-2">
                {verificationPrompt}
              </p>
              <CopyButton
                value={verificationPrompt}
                label="Copy prompt"
                copiedLabel="Prompt copied"
                fallbackLabel="Verification prompt to copy"
              />
              <p className="text-sm text-muted-foreground">
                Look for a successful <code>codemode</code> tool call. It can
                succeed even with no devices online. To see device tools, check
                that a paired device is online in{" "}
                <Link
                  to="/dashboard"
                  className="text-foreground underline underline-offset-4"
                >
                  Devices
                </Link>
                .
              </p>
            </div>
          </div>

          <Separator />

          <details className="group">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Having trouble connecting?
              <ChevronDownIcon
                aria-hidden="true"
                className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <dl className="flex flex-col gap-3 pb-1 text-sm">
              <div>
                <dt className="font-medium">
                  There’s no place to add a server.
                </dt>
                <dd className="text-muted-foreground">
                  Check that your app, plan, and workspace allow custom remote
                  MCP servers with OAuth and tool calls.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  The URL or sign-in doesn’t work.
                </dt>
                <dd className="text-muted-foreground">
                  Use the copied MCP server URL. Cloud apps need to reach it
                  over HTTPS from their network. Start sign-in again from your
                  app and use the account you used to pair your devices.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  The app is authorized, but tools are missing.
                </dt>
                <dd className="text-muted-foreground">
                  Check that Device MCP is enabled in your app and retry the
                  prompt. The app sees one MCP tool, <code>codemode</code>; it
                  discovers each online device’s tools through that tool.
                </dd>
              </div>
            </dl>
          </details>
        </CardContent>
      </Card>
    </section>
  )
}
