# Installation

## Source CLI

Requires Node.js 26 and pnpm 12.18.0 (`packageManager` in `package.json`). For a local gateway, see [Self-hosting](self-hosting.md) first; local examples below assume it is already running.

Before running a device, note that no per-tool permissions or approval hooks exist. A connected MCP client can run the device's shell and file tools (`bash`, `read`, `edit`, `write`) and configured local MCP tools as the OS user running `device-mcp run`.

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js --version
```

`--version` prints the version from `packages/cli/package.json`. `--gateway-url` overrides `GATEWAY_URL`, which overrides the built-in gateway URL. `DEVICE_MCP_CONFIG_DIR` overrides the config directory for `credential.json` and `mcp.json`. A single `credential.json` stores one gateway/device; running against a different gateway performs device-code authorization and overwrites it.

Use an explicit localhost gateway and isolated config directory so the examples do not reach production or overwrite personal credentials:

```sh
DEVICE_MCP_CONFIG_DIR=/path/to/config node packages/cli/dist/index.js run --gateway-url http://localhost:8787 --name my-device
GATEWAY_URL=http://localhost:8787 DEVICE_MCP_CONFIG_DIR=/path/to/config node packages/cli/dist/index.js run
```

`run` prints the verification URL and user code for browser approval; `status`, `revoke`, and `logout` are also available.

## Binary and releases

Standalone binaries are built with Bun 1.4.5; Bun is not required at runtime.

```sh
pnpm build:binary
```

This produces `dist-binary/device-mcp` and `dist-binary/photon_rs_bg.wasm`. The binary must remain in the same directory as `photon_rs_bg.wasm`. `scripts/build-binary.sh --release <dir>` writes `device-mcp-windows-x64.zip`, `device-mcp-linux-x64.tar.gz`, `device-mcp-linux-arm64.tar.gz`, `device-mcp-darwin-x64.tar.gz`, and `device-mcp-darwin-arm64.tar.gz`; each archive contains the executable and `photon_rs_bg.wasm`. `.github/workflows/release.yml` generates `SHA256SUMS.txt` for `v*` tags.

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

After verification, extract into a directory you control, keeping the executable and `photon_rs_bg.wasm` together. Upgrade by verifying and extracting a newer archive and replacing both files together.

## Windows installer

Place `device-mcp-windows-x64.zip` and `SHA256SUMS.txt` in one directory:

```powershell
.\scripts\install-windows.ps1 -ArchiveDir .\release-files -NoAutostart
```

`-ArchiveDir` reads the local release files and verifies the archive checksum and packaged version. `-NoAutostart` disables autostart without prompting. Without `-ArchiveDir`, the direct release URL only works when release assets are publicly accessible; private users must supply downloaded files via `-ArchiveDir`.

## MCP client

Connect a Streamable HTTP MCP client with OAuth support to `<gateway-url>/mcp`. OAuth uses dynamic client registration with PKCE and browser sign-in/consent. `/mcp` exposes one tool, `codemode`; inside it, use `await tools.list_devices()` and `search(...)`.
