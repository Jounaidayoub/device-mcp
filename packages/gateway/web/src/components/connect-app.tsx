import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useState } from "react"

import claudeLogo from "@/assets/models-dev/anthropic.svg?no-inline"
import copilotLogo from "@/assets/models-dev/github-copilot.svg?no-inline"
import chatGptLogo from "@/assets/models-dev/openai.svg?no-inline"
import openCodeLogo from "@/assets/models-dev/opencode.svg?no-inline"
import {
  ClientLogo,
  CopyableField,
  ErrorAlert,
} from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { resourceQuery } from "@/lib/resource-query"

const verificationPrompt =
  "Use Device MCP’s codemode to list my devices, their online status, available MCP servers, and skills. Don’t run any device tools."

const recipes = [
  {
    name: "Claude",
    logo: claudeLogo,
    steps: [
      "In the Connectors directory, select Add → Add custom connector.",
      "Paste the URL and choose OAuth (Sign in now). Use automatic registration if asked.",
      "Select Add, then Connect if shown, and sign in.",
    ],
    docs: "https://claude.com/docs/connectors/custom/add-unlisted",
  },
  {
    name: "ChatGPT",
    logo: chatGptLogo,
    steps: [
      "In ChatGPT on the web, open Plugins → + → Add custom MCP server.",
      "Paste the URL under Connection and choose OAuth. Use automatic registration if asked.",
      "Review, create, and install the plugin. Sign in when asked, then type @ to select it in chat.",
    ],
    docs: "https://developers.openai.com/api/docs/guides/custom-mcp-server",
  },
  {
    name: "Cursor",
    steps: [
      "In Cursor Settings → MCP, add a new remote MCP server.",
      "Choose Streamable HTTP, paste the URL, and complete OAuth sign-in when prompted.",
    ],
    docs: "https://docs.cursor.com/context/model-context-protocol",
  },
  {
    name: "VS Code",
    logo: copilotLogo,
    steps: [
      "With Copilot selected, run MCP: Add Server from the Command Palette.",
      "Choose HTTP, paste the URL, and save it as device-mcp.",
      "Review the trust prompt and sign in when asked.",
    ],
    docs: "https://code.visualstudio.com/docs/agent-customization/mcp-servers",
  },
  {
    name: "OpenCode",
    logo: openCodeLogo,
    steps: [
      "In OpenCode V2, run:",
      "If authentication is needed, open /mcps, select device-mcp, and sign in.",
    ],
    example: 'opencode mcp add device-mcp --global --url "MCP_SERVER_URL"',
    docs: "https://opencode.ai/docs/mcp-servers",
  },
  {
    name: "Other app",
    steps: [
      "Add a remote MCP server named Device MCP and paste the URL.",
      "Choose Streamable HTTP and OAuth with automatic registration.",
      "Connect and sign in with the account you used to pair your devices.",
    ],
    docs: "https://modelcontextprotocol.io/specification/latest/basic/authorization",
  },
]

export function ConnectApp() {
  const [selectedApp, setSelectedApp] = useState(recipes[0].name)
  const metadataQuery = useQuery(resourceQuery)
  const resource = metadataQuery.data?.resource.href

  return (
    <section id="connect-an-app" aria-labelledby="connect-an-app-heading">
      <Card>
        <CardHeader>
          <h2
            id="connect-an-app-heading"
            data-slot="card-title"
            className="font-heading text-lg leading-snug font-semibold tracking-tight text-foreground"
          >
            Connect an app
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-medium text-foreground">
              1. Copy the MCP URL
            </h3>
            {resource ? (
              <CopyableField
                value={resource}
                label="Copy URL"
                fallbackLabel="MCP server URL to copy"
              />
            ) : metadataQuery.isPending ? (
              <>
                <span className="sr-only" role="status">
                  Loading the MCP server URL…
                </span>
                <Skeleton aria-hidden="true" className="h-10 w-full" />
              </>
            ) : (
              <ErrorAlert
                message="Could not load the MCP server URL from the gateway."
                onRetry={() => void metadataQuery.refetch()}
                retryDisabled={metadataQuery.isFetching}
              />
            )}
          </div>

          <Alert variant="warning" role="note">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>
              <strong className="font-medium text-foreground">
                Only authorize apps you trust.
              </strong>{" "}
              Authorized apps may read or change files and run commands on your
              devices.
            </AlertDescription>
          </Alert>

          <Separator />

          <div className="flex min-w-0 flex-col gap-3">
            <h3 className="text-sm font-medium text-foreground">
              2. Choose your app
            </h3>
            <Tabs
              value={selectedApp}
              onValueChange={(value) => {
                if (typeof value === "string") setSelectedApp(value)
              }}
              className="gap-4"
            >
              <TabsList className="flex w-full flex-wrap justify-start gap-1 p-1 group-data-horizontal/tabs:h-auto">
                {recipes.map(({ name, logo }) => (
                  <TabsTrigger
                    key={name}
                    value={name}
                    className="flex-none gap-1.5 px-2.5 py-1.5"
                  >
                    {logo ? (
                      <ClientLogo src={logo} className="size-4" />
                    ) : (
                      <AppWindowIcon
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    )}
                    <span>{name}</span>
                  </TabsTrigger>
                ))}
              </TabsList>

              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                <div className="min-w-0">
                  {recipes.map((recipe) => {
                    const resolvedExample = recipe.example?.replaceAll(
                      "MCP_SERVER_URL",
                      resource ?? "MCP_SERVER_URL"
                    )
                    return (
                      <TabsContent
                        key={recipe.name}
                        value={recipe.name}
                        className="flex flex-col items-start gap-3"
                      >
                        <ol
                          aria-label={`${recipe.name} setup`}
                          className="flex w-full list-decimal flex-col gap-2 pl-5 text-sm text-foreground"
                        >
                          {recipe.steps.map((step, index) => (
                            <li key={step} className="leading-relaxed">
                              {index === 0 && resolvedExample && !resource
                                ? "In OpenCode V2, replace MCP_SERVER_URL with the copied URL and run:"
                                : step}
                              {index === 0 && resolvedExample && (
                                <CopyableField
                                  key={resolvedExample}
                                  value={resolvedExample}
                                  label="Copy command"
                                  fallbackLabel="OpenCode command to copy"
                                  className="mt-2"
                                />
                              )}
                            </li>
                          ))}
                        </ol>
                        <a
                          href={recipe.docs}
                          aria-label={`Official ${recipe.name} setup guide`}
                          className="text-link inline-flex min-h-8 items-center gap-1 rounded-sm text-sm"
                        >
                          Official setup guide
                          <ArrowUpRightIcon
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        </a>
                      </TabsContent>
                    )
                  })}
                </div>

                <Separator className="lg:hidden" />
                <Separator
                  orientation="vertical"
                  className="hidden lg:block"
                />

                <div className="flex min-w-0 flex-col gap-2.5">
                  <h3 className="text-sm font-medium text-foreground">
                    3. Verify in your app
                  </h3>
                  <CopyableField
                    value={verificationPrompt}
                    label="Copy prompt"
                    fallbackLabel="Verification prompt to copy"
                    multiline
                  />
                  <p className="text-sm text-muted-foreground">
                    Paste into chat. A successful tool call confirms the
                    connection.
                  </p>
                </div>
              </div>
            </Tabs>
          </div>

          <Separator />

          <Collapsible>
            <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm py-1 text-sm font-medium text-foreground transition-colors hover:text-foreground">
              <span>Troubleshooting</span>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <dl className="flex flex-col gap-3 text-sm">
                <div className="flex flex-col gap-0.5">
                  <dt className="font-medium text-foreground">
                    There’s no place to add a server.
                  </dt>
                  <dd className="text-muted-foreground">
                    Check your plan and workspace settings. On Claude Team or
                    Enterprise, ask a workspace owner to add the connector.
                  </dd>
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="font-medium text-foreground">
                    The URL or sign-in doesn’t work.
                  </dt>
                  <dd className="text-muted-foreground">
                    Cloud apps must reach the URL over HTTPS. Restart sign-in
                    from your app and use the account you paired your devices
                    with.
                  </dd>
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="font-medium text-foreground">
                    The app is authorized, but tools are missing.
                  </dt>
                  <dd className="text-muted-foreground">
                    Enable Device MCP in the conversation. To see device tools,
                    make sure a paired device is online in{" "}
                    <Link to="/dashboard" className="text-link">
                      Devices
                    </Link>
                    . The app discovers them through{" "}
                    <code className="rounded border border-border/70 bg-code-bg px-1.5 py-0.5 font-mono text-xs text-foreground">
                      codemode
                    </code>
                    .
                  </dd>
                </div>
              </dl>
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
      </Card>
    </section>
  )
}
