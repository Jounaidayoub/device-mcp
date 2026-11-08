# Handoff

Ephemeral state. Read `docs/INTENT.md` first.

## Stack

- `main <- intent <- scaffold`
- `intent`: product intent, boundaries, contracts, AGENTS, old docs deleted.
- `scaffold`: four-package skeleton generated with current tools.
- `core`: wire contract implemented. Next: W2 host and W3 gateway auth/data in parallel worktrees.

## Target

- `core`: wire types, DeviceConnection, errors, tool names.
- `host`: Pi executor and outbound WebSocket connector.
- `cli`: signup/login, device authorization, register device, store credential, run host.
- `gateway`: Cloudflare Worker only. Hono, Better Auth, D1 plus Drizzle, MCP, Durable Object device channel.

Gateway must not import host or Pi. Host must not import gateway.

## Auth

- User: Better Auth email/password plus device authorization for CLI.
- Device: custom scoped token, hashed in D1, used only for device WebSocket.
- MCP: Better Auth MCP OAuth, dynamic client registration, JWT.
- Skip CIMD for now.
- Minimal sign-in/consent HTML pages live in Worker.
- `PUBLIC_GATEWAY_URL` drives baseURL, issuer, MCP resource.

## Workstreams

W0 scaffold, W1 core, W2 host, W3 gateway auth/data, W4 gateway device channel, W5 gateway MCP, W6 CLI, W7 integration.

## Models

- Primary: `openrouter/stealth/crouton-alpha`
- Fallback: `openrouter/openai/gpt-6-luna`

## Rules

- Use official generators and current versions.
- No hand-written generated files.
- No comments.
- No fake devices, seeds, auth bypasses, or verification scripts.
- Subagents ask before changing contracts or crossing package boundaries.
