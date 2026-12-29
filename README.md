# Device MCP

Device MCP lets an AI app use tools on a computer you connect. It can read and edit files, run shell commands, and use MCP servers you've configured on that computer. For example, you can ask an app on a laptop to read a file on a connected workstation.

## Get started

**Available now:** If you have access to this private repository and a running Device MCP gateway, you can build the device CLI from source. The gateway is the web service you sign in to, pair devices with, and connect your AI app to.

**Planned:** Installers for Linux, Windows, and macOS via GitHub Releases. The planned paths are `releases/latest/download/install.sh` and `releases/latest/download/install.ps1`. There are no public downloads yet.

Only authorize AI apps you trust. Once authorized, an app can use the connected device's shell, files, and configured MCP tools with the permissions of the OS user running Device MCP. There is no per-tool approval prompt.

### 1. Connect your computer

Open a terminal in your checkout on the computer where you want tools to run. With Node.js 26 and pnpm 12.18.0 installed, run:

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js connect --gateway-url "YOUR_GATEWAY_URL" --name "my-computer"
```

Replace `YOUR_GATEWAY_URL` with the base URL of your gateway, without `/mcp`. Open the verification link printed in the terminal and sign in. Check that the browser shows the same code as your terminal, select **Pair device**, then return to the terminal to finish. Check that the computer is online in your gateway's **Devices** view or with `node packages/cli/dist/index.js status`.

See [Installation](docs/installation.md) for platform requirements, binary builds, and commands for starting, stopping, or disconnecting a device.

### 2. Connect your AI app

Add your gateway URL followed by `/mcp` as a remote MCP server in your AI app. The app needs to support Streamable HTTP and OAuth with dynamic client registration and PKCE. When the app opens a browser, sign in with the same gateway account you used to pair the computer and choose **Allow** if you want to grant access. You can see authorized apps in the gateway's **Apps** view.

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
