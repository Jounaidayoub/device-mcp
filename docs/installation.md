# Installation

## Install a release build

The installers run as your current user and don't need administrator access, Node.js, or a GitHub token. They support Linux x64 and arm64, Windows x64, and macOS x64 and arm64 on a best-effort basis.

Linux and macOS:

```sh
curl -fsSL https://devicemcp.jounaid.dev/install.sh | bash
```

Windows PowerShell:

```powershell
irm https://devicemcp.jounaid.dev/install.ps1 | iex
```

Open a new terminal and run `device-mcp connect`. You can also [download the Windows executable](https://github.com/Jounaidayoub/device-mcp/releases/latest/download/device-mcp-windows-x64.exe) and double-click it to start setup.

### Manual downloads

[Latest release and checksums](https://github.com/Jounaidayoub/device-mcp/releases/latest)

From a checkout, put `SHA256SUMS.txt` and the matching asset from the **same build** in `release-files`. The installer verifies the asset's SHA-256 checksum before opening it and checks the executable's version before installing it.

| Platform | Archive |
| --- | --- |
| Linux x64 | `device-mcp-linux-x64.tar.gz` |
| Linux arm64 | `device-mcp-linux-arm64.tar.gz` |
| Windows x64 | `device-mcp-windows-x64.zip` |
| macOS x64 | `device-mcp-darwin-x64.tar.gz` |
| macOS arm64 | `device-mcp-darwin-arm64.tar.gz` |

Linux and macOS:

```sh
bash scripts/install.sh --archive-dir ./release-files
```

The executable is installed in `~/.local/share/device-mcp/app` (or under `$XDG_DATA_HOME/device-mcp/app` if set). The installer links it as `~/.local/bin/device-mcp`. If your shell doesn't include `~/.local/bin` on `PATH`, the installer prints a command using the full path. Use `--no-path` to skip the link. Linux needs `curl` for downloads and `sha256sum` or `shasum` to verify assets.

Windows PowerShell:

```powershell
.\scripts\install.ps1 -ArchiveDir .\release-files
```

The executable is installed in `%LOCALAPPDATA%\Programs\device-mcp`, which the installer adds to your user `PATH`. Open a new terminal to use `device-mcp`. `-InstallDir` overrides the location; `-NoPath` skips the `PATH` change. If you have used `.\scripts\install-windows.ps1` before, it still accepts the same options.

The installers also accept an archive containing just the executable. For a local install, you can supply a listed standalone executable instead of its matching archive. If an archive contains a WASM sidecar, the installer keeps it alongside the executable.

### Connect your device

After a fresh install, run `device-mcp connect` from the directory you want device tools to use. Follow the browser verification instructions in the terminal. In builds that support `connect --no-autostart`, the first browser-approved connection tries to enable login startup unless you've already made a choice. Run `device-mcp connect --no-autostart` to opt out during setup, or `device-mcp autostart disable` to turn off existing login startup. The Windows installer also supports `-Autostart` and `-NoAutostart`.

Only connect devices to MCP clients you trust. A connected client can run shell and file tools and configured local MCP tools as the OS user running the daemon.

### Update, roll back, or uninstall

Run the installer again to update at the same location. To roll back, supply the older release files and pin the version with `--version vX.Y.Z` on Linux/macOS or `-Version vX.Y.Z` on Windows. These flags also select the release tag when installing from public release assets. Stop any legacy foreground `device-mcp run` before updating.

An update keeps saved configuration, device credentials, connection intent, and login startup at the existing path. If the daemon was running, the installer stops it and prints `device-mcp start` to run from your usual working directory. `start` respects a previous `disconnect`.

```sh
bash scripts/install.sh --uninstall
```

```powershell
.\scripts\install.ps1 -Uninstall
```

Use the same install location and configuration environment you used to install and run the daemon. Uninstall removes the program, its launcher or installer-managed `PATH` entry, and login startup. It keeps local configuration and device registration by default. If you're retiring this device, run `device-mcp logout` before uninstalling or revoke it in the device dashboard.

## Source CLI

Install Git, Node.js 26 and pnpm 12.18.0. Choose a folder you can keep in place for startup at login.

Before connecting a device, note that no per-tool permissions or approval hooks exist. A connected MCP client can run the device's shell and file tools and configured local MCP tools as the OS user running the daemon.

```sh
git clone https://github.com/Jounaidayoub/device-mcp.git
cd device-mcp
pnpm install --frozen-lockfile
pnpm --filter "@device-mcp/cli..." build
node packages/cli/dist/index.js --version
```

Return to **Add a device** in your gateway and run the pairing command in the same terminal. `DEVICE_MCP_CONFIG_DIR` overrides the location of `credential.json` and `mcp.json`.

To test against a local gateway, use a temporary runtime directory alongside isolated configuration:

```sh
state="$(mktemp -d)"
export DEVICE_MCP_CONFIG_DIR="$state/config"
export DEVICE_MCP_RUNTIME_DIR="$state/runtime"
node packages/cli/dist/index.js connect --gateway-url http://localhost:8787 --name my-device
node packages/cli/dist/index.js status
node packages/cli/dist/index.js stop
```

## Daemon commands

- `connect` starts the background daemon. On first use it prints a browser verification URL and user code. Later connections reuse the saved device. `--gateway-url` takes precedence over `GATEWAY_URL`; with neither set, a saved gateway takes precedence over the built-in default. Use `logout` on the old gateway before selecting a different one.
- `start`, `stop`, and `restart` manage the daemon. `start` resumes a saved connection if it was not explicitly disconnected. `status` works while stopped. `logs` shows recent daemon events from the current process.
- `disconnect` takes the device offline and preserves its registration. `logout` asks the gateway to revoke the device and removes the local credential. If the gateway cannot confirm the revoke, use the gateway's device dashboard.
- `daemon` runs in the foreground for troubleshooting. The legacy `run` command still connects in the foreground; `revoke` remains a `logout` alias.
- `autostart enable` and `autostart disable` configure future logins through systemd user units, a macOS LaunchAgent, or Windows Task Scheduler. Choose a stable install path and run `enable` from the working directory you want for device tools. Re-enable after intentionally moving the installation.

Linux uses the system util-linux `flock` utility; macOS uses system Perl for the same lock. On both platforms the socket defaults to `~/.device-mcp-runtime`. If a long or network-mounted home path cannot host the socket, use the same absolute `DEVICE_MCP_RUNTIME_DIR` on a local filesystem for all device commands. On Windows the daemon uses inbox Windows PowerShell for protected named pipes. Manual startup does not require a login service manager.

## Binary and releases

Standalone binaries are built with Bun 1.4.5; Bun is not required at runtime.

```sh
pnpm build:binary
```

`scripts/build-binary.sh --release <dir>` writes archives for Windows x64, Linux x64/arm64, and macOS x64/arm64. `.github/workflows/release.yml` generates `SHA256SUMS.txt` for release tags. To try the installer with archives you built yourself, generate the checksum file in the output directory:

```sh
sha256sum device-mcp-*.tar.gz device-mcp-*.zip > SHA256SUMS.txt
```

Use `shasum -a 256` in place of `sha256sum` on macOS. If you unpack a build with `photon_rs_bg.wasm` manually, keep it beside the executable.

A release tag must be `v` plus the exact version printed by `--version` (`packages/cli/package.json`). There is no current npm package.

## MCP client

Connect a Streamable HTTP MCP client with OAuth support to `<gateway-url>/mcp`. OAuth uses dynamic client registration with PKCE and browser sign-in/consent. `/mcp` exposes one tool, `codemode`; inside it, use `await tools.list_devices()` and `search(...)`.
