# Installation

## Source CLI

Requires Node.js 26 and pnpm 12.18.0 (`packageManager` in `package.json`). For a local gateway, see [Self-hosting](self-hosting.md) first; local examples below assume it is already running.

Before connecting a device, note that no per-tool permissions or approval hooks exist. A connected MCP client can run the device's shell and file tools and configured local MCP tools as the OS user running the daemon.

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js --version
```

`--version` prints the version from `packages/cli/package.json`. `DEVICE_MCP_CONFIG_DIR` overrides the location of `credential.json` and `mcp.json`.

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

- `connect` starts the background daemon. On first use it prints a browser verification URL and user code and offers login startup in an interactive terminal (default off). Later connections reuse the saved device. `--gateway-url` takes precedence over `GATEWAY_URL`; with neither set, a saved gateway takes precedence over the built-in default. Use `logout` on the old gateway before selecting a different one.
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

This produces `dist-binary/device-mcp` (`device-mcp.exe` on Windows) and `dist-binary/photon_rs_bg.wasm`. Keep the executable and WASM file together. `scripts/build-binary.sh --release <dir>` writes archives for Windows x64, Linux x64/arm64, and macOS x64/arm64. `.github/workflows/release.yml` generates `SHA256SUMS.txt` for `v*` tags.

A release tag must be `v` plus the exact version printed by `--version` (`packages/cli/package.json`). There is no current npm package and no current public release assets; the repository is private.

## Linux and macOS archives

Download the archive and `SHA256SUMS.txt` from the same release and verify the archive before extracting. Use the matching archive filename for `linux-x64`, `linux-arm64`, `darwin-x64`, or `darwin-arm64`.

Linux:

```sh
grep ' device-mcp-linux-x64.tar.gz$' SHA256SUMS.txt | sha256sum -c -
```

macOS:

```sh
grep ' device-mcp-darwin-arm64.tar.gz$' SHA256SUMS.txt | shasum -a 256 -c -
```

After verification, extract into a directory you control, keeping the executable and `photon_rs_bg.wasm` together. Before upgrading, run `device-mcp stop`, replace both files at the same path, then run `device-mcp start` (or `connect` if you explicitly disconnected).

## Windows installer

Place `device-mcp-windows-x64.zip` and `SHA256SUMS.txt` in one directory:

```powershell
.\scripts\install-windows.ps1 -ArchiveDir .\release-files
```

`-ArchiveDir` reads the local release files and verifies the archive checksum and packaged version. Use `-Autostart` to opt in or `-NoAutostart` to disable it. Updates preserve existing opt-in by default and migrate a previous installer-created login entry at the same install path to Task Scheduler. The installer stops an existing daemon; run `device-mcp start` after updating. Stop any legacy foreground `run` process before upgrading. Installer-enabled login startup uses your home directory; run `device-mcp autostart enable` from another directory to change it.

Without `-ArchiveDir`, the direct release URL only works when release assets are publicly accessible; private users must supply downloaded files via `-ArchiveDir`.

## MCP client

Connect a Streamable HTTP MCP client with OAuth support to `<gateway-url>/mcp`. OAuth uses dynamic client registration with PKCE and browser sign-in/consent. `/mcp` exposes one tool, `codemode`; inside it, use `await tools.list_devices()` and `search(...)`.
