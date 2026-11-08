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

## Gateway (W3, deployed)

- URL: `https://device-mcp-gateway.jounaidayoub1.workers.dev`
- Worker: `packages/gateway`, branch `gateway-auth`. Fresh D1 `device-mcp-gateway` (`1b34f7a0-50e1-4ce9-bf25-4fdbd4d3e046`), binding `DB`. Old D1 databases untouched.
- Better Auth: email/password, `bearer()`, `jwt()`, plain `deviceAuthorization({ verificationUri: "/device" })`, `mcp()` with unauthenticated dynamic client registration (`infer` app type). CIMD skipped. `PUBLIC_GATEWAY_URL` (secret) drives baseURL and MCP resource (`${PUBLIC_GATEWAY_URL}/mcp`); falls back to request origin when unset.
- Routes: `GET /health`, `/api/auth/*`, `/.well-known/{oauth-authorization-server,openid-configuration,oauth-protected-resource,oauth-protected-resource/mcp}`, `GET /sign-in`, `GET /consent`, `GET /device`, `POST /devices/register`.
- Migration: `packages/gateway/drizzle/0000_blue_pestilence.sql` (14 tables: 13 auth + `device`), applied remotely.
- Device register contract:
  - Request: `POST /devices/register`, signed-in Better Auth session required (cookie or `Authorization: Bearer`), JSON body `{"name": string, "platform": string}`.
  - Success: `201 {"id", "name", "platform", "token"}`. Token returned once; D1 stores only `sha256(token)` in `device.token_hash`. `ownerId` is the session user; device row is created server-side.
  - Unauthenticated: `401 {"error":"unauthorized"}`. Missing fields: `400`.
- Verified: `/health`, 401 on register, OAuth/OIDC metadata, JWKS, protected-resource metadata, signup → session → register (hash + owner checked in D1), device code → claim → approve → access token, unauthenticated DCR. Test rows deleted after verification.

## Models

- Primary: `openrouter/stealth/crouton-alpha`
- Fallback: `openrouter/openai/gpt-6-luna`

## Rules

- Use official generators and current versions.
- No hand-written generated files.
- No comments.
- No fake devices, seeds, auth bypasses, or verification scripts.
- Subagents ask before changing contracts or crossing package boundaries.
