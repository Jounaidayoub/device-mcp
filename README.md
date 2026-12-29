# Device MCP

Device MCP lets an AI app use tools on a computer you connect. It can read and edit files, run shell commands, and use MCP servers you've configured on that computer. For example, you can ask an app on a laptop to read a file on a connected workstation.

## Get started

Open [Add a device](https://devicemcp.jounaid.dev/dashboard?view=setup) for your pairing command. Until the first [release](https://github.com/Jounaidayoub/device-mcp/releases), build the CLI from source.

Only authorize AI apps you trust. Once authorized, an app can use the connected device's shell, files, and configured MCP tools with the permissions of the OS user running Device MCP. There is no per-tool approval prompt.

### 1. Connect your computer

On the computer where you want tools to run, install Git, Node.js 26 and pnpm 12.18.0, then run:

```sh
git clone https://github.com/Jounaidayoub/device-mcp.git
cd device-mcp
pnpm install --frozen-lockfile
pnpm --filter "@device-mcp/cli..." build
node packages/cli/dist/index.js connect --gateway-url https://devicemcp.jounaid.dev --name "my-computer"
```

Open the verification link printed in the terminal and sign in. Check that the browser shows the same code as your terminal, select **Pair device**, then return to the terminal to finish. Check that the computer is online in your gateway's **Devices** view or with `node packages/cli/dist/index.js status`.

See [Installation](docs/installation.md) for platform requirements, binary builds, and commands for starting, stopping, or disconnecting a device.

### 2. Connect your AI app

Add `https://devicemcp.jounaid.dev/mcp` as a remote MCP server in your AI app. The app needs to support Streamable HTTP and OAuth with dynamic client registration and PKCE. When the app opens a browser, sign in with the same gateway account you used to pair the computer and choose **Allow** if you want to grant access. You can see authorized apps in the gateway's **Apps** view.

See [Connect an app](docs/clients/README.md) for app-specific instructions.

### 3. Try a tool

Ask your app:

> Use Device MCP to list my connected computers and tell me whether `my-computer` is online.

To check that tools run on the computer itself, save a small text file with harmless content on that computer. Ask the app to read it by its full path and report what it says.

If your app exposes raw MCP calls, call `codemode` with `return await tools.list_devices()` as the `code` argument. See [Code Mode](docs/codemode.md) for tool discovery and call examples.

## Developer docs

- [Configuration](docs/configuration.md) — device and gateway settings.
- [Self-hosting](docs/self-hosting.md) — gateway setup.
- [Host MCP catalog](docs/host.md) — connecting local MCP servers and reloading their tools.
- [Activity](docs/activity.md) — tool activity and observability.
- [Project vision](docs/VISION.md) — exploratory ideas for where Device MCP could go.
