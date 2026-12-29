# Connect an app to Device MCP

1. Sign in to your Device MCP dashboard and open **Apps → Connect an app**.
2. Copy the **MCP server URL**. The dashboard gets this URL from the gateway’s OAuth protected resource metadata. Paste the copied URL as-is so the app uses the right gateway and path.
3. Choose your app’s setup instructions. When the app opens Device MCP in your browser, sign in to the account you used to pair your devices. Review the request before allowing access.

**Only authorize apps you trust.** An authorized app can call tools exposed by your online devices. Depending on the tools, this can include reading or changing files and running commands.

Clients vary by version, plan, and workspace policy. The setup paths explain how to add a remote MCP server; they don’t guarantee that an app or account supports this gateway.

## Claude

1. Open the **Connectors directory**, select **Add**, then **Add custom connector**. On Team or Enterprise, an Owner or a permitted Enterprise role adds the connector under **Organization settings → Connectors**. Choose **Web** if asked.
2. Paste the copied MCP server URL and select **Continue** if shown. For a direct connection, the URL must be reachable over public HTTPS on port 443.
3. Choose **OAuth** or **Sign in now**. If asked how Claude should register, choose **Automatic registration (DCR)** or **Register automatically**.
4. Select **Add**, then **Connect** if shown, and sign in. Team and Enterprise members connect from their own connector list after the connector is added.

Official docs: [Add an unlisted connector](https://claude.com/docs/connectors/custom/add-unlisted) and [Authentication for connectors](https://claude.com/docs/connectors/building/authentication).

## ChatGPT

1. In ChatGPT on the web, open [ChatGPT Plugins](https://chatgpt.com/plugins), select the plus button, then **Add custom MCP server**. Workspace policies may limit who can add or use custom plugins.
2. Enter **Device MCP** as the name and paste the copied HTTPS **Server URL** under **Connection**. Choose **OAuth** and use dynamic client registration if asked.
3. Review the risk warning. If you want to grant access, select **I understand and want to continue** and **Create as a plugin**.
4. Install the plugin, then type `@` in the conversation and select it before trying the verification prompt below.

Official docs: [Add a custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server) and [Authentication](https://developers.openai.com/plugins/build/auth).

## VS Code

1. Enable AI features, open a local project folder, and select **Copilot** in **Session Target**.
2. Run **MCP: Add Server** from the Command Palette. Choose **HTTP**, paste the URL, and enter a server ID such as `device-mcp`. For a personal setup, choose **Global → Copilot Global** if available.
3. Review any trust prompts and follow the browser sign-in when VS Code asks. If you need to start the server or check its output, run **MCP: List Servers**.

Official docs: [Add and use MCP servers in VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers).

## OpenCode V2

Replace `MCP_SERVER_URL` with the URL copied from **Apps**. Use `--global` to make the server available to all your projects, or leave it out for the current project.

```sh
opencode mcp add device-mcp --global --url "MCP_SERVER_URL"
opencode mcp list
```

If the list shows that authentication is needed, enter `/mcps` in OpenCode, select `device-mcp`, and complete sign-in in the browser.

Official docs: [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers).

## Other MCP clients

Use a client that can add a remote MCP server over **Streamable HTTP** and run MCP tools. Create a server named **Device MCP** with the URL copied from **Apps**. Choose OAuth if the client asks for authentication. The client needs OAuth metadata discovery, Dynamic Client Registration (DCR), and browser sign-in using the authorization code flow with PKCE. Start authorization from the client; pairing a device is a separate step.

See the official [MCP transport](https://modelcontextprotocol.io/specification/latest/basic/transports) and [authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization) specifications.

## Check the connection

Enable Device MCP in the conversation if required, then send:

> Use Device MCP’s codemode to list my devices, their online status, and available tool names. Don’t run any device tools.

Check that the app actually calls `codemode` and reports the result. It can use `tools.list_devices()` and `search({ namespace })` inside `codemode` for this check. A tool result with zero devices still confirms the connection. See the [Code Mode guide](../codemode.md) for how tool discovery works.

**Authorized apps** records which apps you’ve granted access to. An entry there doesn’t show whether the app can reach the gateway or call a tool now.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| Your app has no custom MCP option | Check your client version, plan, and workspace settings. You need a client that supports remote Streamable HTTP, OAuth, and MCP tool calls. |
| The app can’t reach the server | Copy the MCP server URL again. A cloud app needs to reach the gateway over HTTPS from its own network; a loopback URL such as `localhost` points to the app’s environment. |
| Sign-in doesn’t open or doesn’t finish | Reopen the authorization flow from your app. Use the same Device MCP account you used to pair your devices. If automatic registration fails, check whether the client supports OAuth dynamic client registration. |
| The app is authorized but doesn’t call `codemode` | Enable Device MCP in the conversation and check the app’s tool approvals. If the app filters the server’s tool, authorization alone won’t make it available. |
| `codemode` works but a device or its tools don’t appear | Open **Devices** and check that the device is paired to this account and is online. The gateway exposes one top-level MCP tool, `codemode`, even when no devices are online. Device tools are discovered inside it for online devices. |

Picker logos come from [models.dev](https://github.com/anomalyco/models.dev/tree/65c6d48eb3152eb5d2c827eb1cbad763f96650f7/providers). The dashboard ships the [MIT license and copyright notice](../../packages/gateway/web/public/models-dev-license.txt).
