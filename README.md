# Device MCP

Device MCP lets an AI app use tools on a computer you connect. It can read and edit files, run shell commands, and use MCP servers you've configured on that computer. For example, you can ask an app on a laptop to read a file on a connected workstation.

## Get started

Open [Add a device](https://devicemcp.jounaid.dev/dashboard?view=setup) for guided setup, or [download a binary](https://github.com/Jounaidayoub/device-mcp/releases/latest).

Only authorize AI apps you trust. Once authorized, an app can use the connected device's shell, files, and configured MCP tools with the permissions of the OS user running Device MCP. There is no per-tool approval prompt.

### 1. Connect your computer

**Linux or macOS**

```sh
curl -fsSL https://devicemcp.jounaid.dev/install.sh | bash
```

**Windows** — [download and open the executable](https://github.com/Jounaidayoub/device-mcp/releases/latest/download/device-mcp-windows-x64.exe) or run in PowerShell:

```powershell
irm https://devicemcp.jounaid.dev/install.ps1 | iex
```

On a fresh interactive install, choose whether to connect now. If you do, open
the link printed in the terminal and approve the matching code. A declined or
non-interactive install is ready to connect later with `device-mcp connect`.
Check that your computer is online in **Devices** or run `device-mcp status`.

See [Installation](docs/installation.md) for platform requirements, binary builds, and commands for starting, stopping, or disconnecting a device.

### 2. Connect your AI app

Add `https://devicemcp.jounaid.dev/mcp` as a remote MCP server in your AI app. The app needs to support Streamable HTTP and OAuth with dynamic client registration and PKCE. When the app opens a browser, sign in with the same gateway account you used to pair the computer and choose **Allow** if you want to grant access. You can see authorized apps in the gateway's **Apps** view.

See [Connect an app](docs/clients/README.md) for app-specific instructions.

### 3. Try a tool

Ask your app:

> Use Device MCP to list my connected computers and tell me which ones are online.

To check that tools run on the computer itself, save a small text file with harmless content on that computer. Ask the app to read it by its full path and report what it says.

If your app exposes raw MCP calls, call `codemode` with `return await tools.list_devices()` as the `code` argument. See [Code Mode](docs/codemode.md) for tool discovery and call examples.

## Developer docs

- [Configuration](docs/configuration.md) — device and gateway settings.
- [Self-hosting](docs/self-hosting.md) — gateway setup.
- [Host MCP catalog](docs/host.md) — connecting local MCP servers and reloading their tools.
- [Activity](docs/activity.md) — tool activity and observability.
- [Project vision](docs/VISION.md) — exploratory ideas for where Device MCP could go.
