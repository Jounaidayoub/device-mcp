import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useState } from "react"

import claudeLogo from "@/assets/models-dev/anthropic.svg?no-inline"
import copilotLogo from "@/assets/models-dev/github-copilot.svg?no-inline"
import chatGptLogo from "@/assets/models-dev/openai.svg?no-inline"
import openCodeLogo from "@/assets/models-dev/opencode.svg?no-inline"
import { CopyButton, ErrorAlert } from "@/components/page-chrome"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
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
  const recipe = recipes.find(({ name }) => name === selectedApp) ?? recipes[0]
  const metadataQuery = useQuery(resourceQuery)
  const resource = metadataQuery.data?.resource.href
  const resolvedExample = recipe.example?.replaceAll(
    "MCP_SERVER_URL",
    resource ?? "MCP_SERVER_URL"
  )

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
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="font-medium">1. Copy the MCP URL</h3>
            {resource ? (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 [&>input]:col-span-2">
                <code className="min-w-0 rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs wrap-anywhere">
                  {resource}
                </code>
                <CopyButton
                  value={resource}
                  label="Copy URL"
                  copiedLabel="URL copied"
                  fallbackLabel="MCP server URL to copy"
                  variant="default"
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

          <Alert role="note">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>
              <strong>Only authorize apps you trust.</strong> Authorized apps
              may read or change files and run commands on your devices.
            </AlertDescription>
          </Alert>

          <Separator />

          <FieldSet className="min-w-0">
            <FieldLegend variant="label" className="mb-2">
              2. Choose your app
            </FieldLegend>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {recipes.map(({ name, logo }) => (
                <label
                  key={name}
                  className="group/choice flex min-h-10 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border bg-control px-2 font-medium hover:border-ring/70 has-checked:border-ring has-checked:bg-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring sm:gap-2 sm:px-2.5"
                >
                  <input
                    type="radio"
                    name="mcp-app"
                    className="sr-only"
                    checked={name === selectedApp}
                    onChange={() => setSelectedApp(name)}
                  />
                  {logo ? (
                    <span
                      aria-hidden="true"
                      className="size-4 shrink-0 bg-current mask-contain mask-center mask-no-repeat"
                      style={{ maskImage: `url("${logo}")` }}
                    />
                  ) : (
                    <AppWindowIcon
                      aria-hidden="true"
                      className="size-4 shrink-0"
                    />
                  )}
                  <span className="min-w-0 wrap-anywhere">{name}</span>
                  <CheckIcon
                    aria-hidden="true"
                    className="invisible ml-auto size-3.5 shrink-0 group-has-checked/choice:visible"
                  />
                </label>
              ))}
            </div>
          </FieldSet>

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col items-start gap-2">
              <ol
                aria-label={`${recipe.name} setup`}
                className="flex list-decimal flex-col gap-1.5 pl-5"
              >
                {recipe.steps.map((step, index) => (
                  <li key={step}>
                    {index === 0 && resolvedExample && !resource
                      ? "In OpenCode V2, replace MCP_SERVER_URL with the copied URL and run:"
                      : step}
                    {index === 0 && resolvedExample && (
                      <div className="mt-2 flex flex-col items-start gap-2">
                        <code className="block w-full rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs wrap-anywhere">
                          {resolvedExample}
                        </code>
                        <CopyButton
                          key={resolvedExample}
                          value={resolvedExample}
                          label="Copy command"
                          copiedLabel="Command copied"
                          fallbackLabel="OpenCode command to copy"
                          size="sm"
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              <a
                href={recipe.docs}
                aria-label={`Official ${recipe.name} setup guide`}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-sm text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Official setup guide
                <ArrowUpRightIcon
                  className="size-3.5 shrink-0"
                  aria-hidden="true"
                />
              </a>
            </div>

            <div className="flex min-w-0 flex-col items-start gap-2 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
              <h3 className="font-medium">3. Verify in your app</h3>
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
                Paste into chat. A successful tool call confirms the connection.
              </p>
            </div>
          </div>

          <Separator />

          <details className="group">
            <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-3 rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Troubleshooting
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
                  Check your plan and workspace settings. On Claude Team or
                  Enterprise, ask a workspace owner to add the connector.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  The URL or sign-in doesn’t work.
                </dt>
                <dd className="text-muted-foreground">
                  Cloud apps must reach the URL over HTTPS. Restart sign-in from
                  your app and use the account you paired your devices with.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  The app is authorized, but tools are missing.
                </dt>
                <dd className="text-muted-foreground">
                  Enable Device MCP in the conversation. To see device tools,
                  make sure a paired device is online in{" "}
                  <Link
                    to="/dashboard"
                    className="text-foreground underline underline-offset-4"
                  >
                    Devices
                  </Link>
                  . The app discovers them through <code>codemode</code>.
                </dd>
              </div>
            </dl>
          </details>
        </CardContent>
      </Card>
    </section>
  )
}
