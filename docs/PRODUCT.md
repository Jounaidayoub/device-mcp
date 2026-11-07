# Product

> Temporary working name: `device-mcp`. Not settled. Keep references generic. This is a disposable prototype — no backward compatibility to preserve, favor clarity over compatibility, don't hold back on rewriting.

## Problem
People have computers everywhere. AI harnesses speak MCP. No standard way to plug a computer into an AI from anywhere without opening ports or hand-rolling tunnels.

## Value
Plug any computer into your AI over standard MCP. Install small client (GUI tray or CLI), it appears in your account, paste one MCP URL into any MCP client, use `list_devices` + `read / bash / edit / write`.

## Audience
Broad, not only developers.
- Developers / headless: CLI for servers, CI, Linux boxes
- Everyone else: GUI tray, installers, QR pairing, plain-English consent, no Node install required

## Core flows (same across surfaces)
1. **Add device:** Sign in -> setup token (QR/copy-paste) -> device online in dashboard, tray green
2. **Connect app:** Paste MCP URL into MCP client -> OAuth consent -> client sees all owner's devices
3. **Use device:** MCP `tools/call` -> ToolCallResult back. Offline devices report offline.

## Surfaces (vary, core stays same)
- Device client: GUI tray (Win/Mac/Linux) + CLI headless + background service
- Web dashboard: devices, apps, settings, pairing
- Gateway: hosted or self-hosted, same UI, switch base URL

## Platform agnostic
Gateway: Cloudflare or self-host (Docker / single binary on VPS). Provide quickstart docs for popular VPS providers.
Transport adapters: WebSocket channel (outbound, NAT friendly) or HTTP (Tailscale, frp, Cloudflare Tunnel, LAN). Same RPC, config-picked.

## Principles
- Core first, surfaces are skins. One Gateway / MCP, one DeviceHost.
- Tools are first-class: `list_devices`, `read`, `bash`, `edit`, `write`.
- Auth delegated to Better Auth (+ `@better-auth/mcp`). No custom auth.
- Build in the open, open source.

## Deferred
- Access model (per-app / per-device / per-tool grants)
- Path/cwd policy (default root = user home, no cwd concept now)
- Plugin API (adapters are implementation variants, not a plugin system)
