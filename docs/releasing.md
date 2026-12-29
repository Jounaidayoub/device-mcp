# Releasing the Device MCP CLI

## Build locally

Use Bash, Node.js 26, pnpm 12.18.0, and Bun 1.4.5. Release builds also need `tar` and `zip`.

```sh
pnpm install --frozen-lockfile
bash scripts/build-binary.sh
bash scripts/build-binary.sh --release release
```

The local build writes `dist-binary/device-mcp` (`device-mcp.exe` on Windows). The release build writes:

| Asset | Archive member |
| --- | --- |
| `device-mcp-linux-x64.tar.gz` | `device-mcp` |
| `device-mcp-linux-arm64.tar.gz` | `device-mcp` |
| `device-mcp-darwin-x64.tar.gz` | `device-mcp` |
| `device-mcp-darwin-arm64.tar.gz` | `device-mcp` |
| `device-mcp-windows-x64.zip` | `device-mcp.exe` |
| `device-mcp-windows-x64.exe` | Same executable as the ZIP |

The binaries embed Pi’s Photon WebAssembly. They do not need a `photon_rs_bg.wasm` file or a Node.js, Bun, or pnpm install to run built-in tools.

## Release workflow

Before tagging, make sure `scripts/install.sh` and `scripts/install.ps1` are in the tagged commit and set the intended version in `packages/cli/package.json`. The Release workflow runs on a `v*` tag push and can be rerun manually against an existing tag. The tag must be `v` plus the exact CLI package version.

The workflow runs workspace checks, packages the binaries, and copies the installer scripts verbatim as `install.sh` and `install.ps1`. `SHA256SUMS.txt` covers the archives, the raw Windows executable, and both scripts. Native smoke jobs run the packaged Linux x64 and Windows x64 binaries from clean working directories, checking `--version` and daemon lifecycle commands. Pull requests can run packaging and smoke checks before the installer scripts land. Only tag-based runs publish release assets, and both scripts and passing smoke jobs are required.

The web build serves `scripts/install.sh` and `scripts/install.ps1` at `/install.sh` and `/install.ps1`. Verify both files against the release checksums after deploying the gateway. The installers fetch binaries from the latest GitHub release by default.

## Verify image processing

Run the exact extracted binary against a local gateway, with fresh config and runtime directories and an empty working directory. The existing local E2E suite accepts the binary path through `DEVICE_MCP_E2E_BINARY`; it exercises authorization and real MCP calls.

To check Photon, connect the packaged binary to the local gateway and call the device’s `read` tool through `codemode` on an image wider than 2,000 pixels. Confirm the response contains a decodable image and reports smaller dimensions. Run with only the executable in its directory and without access to the build-time dependencies. Daemon lifecycle checks alone do not exercise this path.
