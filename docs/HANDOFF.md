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
- API only, no HTML pages in Worker.
- `PUBLIC_GATEWAY_URL` drives baseURL, issuer, MCP resource.

## Workstreams

W0 scaffold, W1 core, W2 host, W3 gateway auth/data, W4 gateway device channel, W5 gateway MCP, W6 CLI, W7 integration.

## Gateway (W3–W5, deployed)

- URL: `https://device-mcp-gateway.jounaidayoub1.workers.dev`
- Worker: `packages/gateway`, branch `gateway-mcp`. Fresh D1 `device-mcp-gateway` (`1b34f7a0-50e1-4ce9-bf25-4fdbd4d3e046`), binding `DB`. Old D1 databases untouched.
- Better Auth: email/password, `bearer()`, `jwt()`, plain `deviceAuthorization({})`, `mcp()` with unauthenticated dynamic client registration (`infer` app type). CIMD skipped. `PUBLIC_GATEWAY_URL` (secret) drives baseURL and MCP resource (`${PUBLIC_GATEWAY_URL}/mcp`); falls back to request origin when unset.
- Routes: `GET /health`, `/api/auth/*`, `/.well-known/{oauth-authorization-server,openid-configuration,oauth-protected-resource,oauth-protected-resource/mcp}`, `POST /devices/register`, `GET /device/ws`, `/mcp`.
- Migration: `packages/gateway/drizzle/0000_blue_pestilence.sql` (14 tables: 13 auth + `device`), applied remotely.
- Device register contract:
  - Request: `POST /devices/register`, signed-in Better Auth session required (cookie or `Authorization: Bearer`), JSON body `{"name": string, "platform": string}`.
  - Success: `201 {"id", "name", "platform", "token"}`. Token returned once; D1 stores only `sha256(token)` in `device.token_hash`. `ownerId` is the session user; device row is created server-side.
  - Unauthenticated: `401 {"error":"unauthorized"}`. Missing fields: `400`.
- Verified: `/health`, 401 on register, OAuth/OIDC metadata, JWKS, protected-resource metadata, signup → session → register (hash + owner checked in D1), device code → claim → approve → access token, unauthenticated DCR. Test rows deleted after verification.

## MCP verification

### Tooling

- MCP verification uses `@mcpjam/cli` (`mcpjam server probe/doctor`, `mcpjam oauth login`, `mcpjam tools list/call`).
- Inspector CLI is secondary for JSON output if needed.

### Discovery (deployed Worker `https://device-mcp-gateway.jounaidayoub1.workers.dev/mcp`)

- `GET /.well-known/oauth-authorization-server` → 200. Returns issuer, authorization/token endpoints, JWKS URI, DCR registration endpoint.
- `GET /.well-known/openid-configuration` → 200. Same OIDC metadata document.
- `GET /.well-known/oauth-protected-resource` → 200. `resource: …/mcp`, `authorization_servers: […/api/auth]`, `bearer_methods_supported: [header]`.
- `GET /.well-known/oauth-protected-resource/mcp` → 200. Same document.
- `GET /mcp` without auth → 401. `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`. Body: `{"jsonrpc":"2.0","error":{"code":-32000,"message":"missing authorization header"},"id":null}`.

### Auth flow (headless, curl + Node, no TTY)

- Signup `POST /api/auth/sign-up/email` `{name,email,password}` → 200, JSON includes `token` (session token). Session cookie also set.
- DCR `POST /api/auth/oauth2/register` → 201. Returns `client_id/secret`, `resources: [https://…/mcp]`. Unauthenticated DCR is allowed. Probe `POST /api/auth/mcp/register` → 404 (not an endpoint; DCR is `/oauth2/register`).
- Device code `POST /api/auth/device/code` `{client_id:"device-mcp-cli"}` → 200. Returns `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `interval`.
- Claim `GET /api/auth/device?user_code=…` with `Authorization: Bearer <session>` → 200, `status: pending`.
- Approve `POST /api/auth/device/approve` `{userCode: …}` → 200 `{"success":true}`.
- Poll `POST /api/auth/device/token` `{grant_type:"urn:ietf:params:oauth:grant-type:device_code",device_code,client_id}` → 200, `access_token`, `token_type: Bearer`. Interval returned by device/code; `authorization_pending`, `slow_down`, `access_denied`, `expired_token` handled.
- Register `POST /devices/register` `Authorization: Bearer <access_token>` `{name,platform}` → 201 `{id,name,platform,token}`. Device token stored only as `sha256` hex in `device.token_hash`. `ownerId` = session user.
- OAuth authorize `GET /api/auth/oauth2/authorize` (PKCE `code_challenge` S256, `resource=…/mcp`, `state`) → 200, redirect to `/consent?…&sig=…`.
- Consent `POST /api/auth/oauth2/consent` `{accept:true, oauth_query: "…"}` → 200, redirect to `/oauth/callback?code=…&state=…&iss=…/api/auth`.
- Token `POST /api/auth/oauth2/token` (`grant_type=authorization_code`, `code`, `code_verifier`, `client_id`, `resource=…/mcp`) → 200, `access_token` is `at+jwt` (EdDSA), `iss=…/api/auth`, `aud=…/mcp`, `azp=client_id`, `sub`, `exp`, `scope`, no `cnf`.
- JWT verify (jose `createLocalJWKSet` + `jwtVerify`): `iss=…/api/auth`, `aud=…/mcp`, `requiredClaims=[azp,exp,sub]`, `typ=at+jwt` → PASS. `cnf` claim rejected (no DPoP required).

### MCP methods (with JWT `Authorization: Bearer …`)

- `initialize` → 200. `serverInfo: {name: "device-mcp-gateway", version: "0.1.0"}`, protocol `2025-03-26`. `capabilities.tools.listChanged: true`.
- `tools/list` → 200. Offline: `[list_devices]`. Online: `[list_devices, read, bash, edit, write]` (Pi tools from the live device).
- `tools/call list_devices` → PASS. Offline: `[{"id":"…","name":"headless-device","platform":"linux","online":false}]`. Online: `online:true`.
- `tools/call read {device, path:"/etc/hostname"}` → PASS 200. Real device output: `light-ThinkPad-T490s\n`.

### Fixes applied

- Well-known bare-root paths now rewrite to Better Auth metadata (`/api/auth/.well-known/*`).
- `resource_metadata` path corrected from `/mcp/.well-known/oauth-protected-resource/mcp` to `/.well-known/oauth-protected-resource/mcp`.
- JWT verify uses `requiredClaims: [azp,exp,sub]`, `typ: at+jwt`, rejects `cnf`.
- `clientRegistrationAllowedResources: [/mcp]`, `clientRegistrationRequirePKCE: true`, `allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`, `clientRegistrationDefaultApplicationType: "infer"`.

### Caveats

- Inspector CLI headless: `initialize`/`tools/list`/`tools/call` initially returned `auth_required` (interactive OAuth needs TTY). Use MCPJam CLI `oauth login --registration dcr --debug-out /tmp/oauth-debug.json` for the OAuth dance, or pass a JWT via `--header "Authorization: Bearer …"`.
- CLI `packages/cli/src/index.ts` is still a stub on `gateway-mcp` (`export {};`). Full device-auth E2E is verified via curl + Node + jose, not the CLI binary. CLI will be slimmed next: `run`, `status`, `logout` only.

## Models

- Primary: `openrouter/stealth/crouton-alpha`
- Fallback: `openrouter/openai/gpt-6-luna`

## Rules

- Use official generators and current versions.
- No hand-written generated files.
- No comments.
- No fake devices, seeds, auth bypasses, or verification scripts.
- Subagents ask before changing contracts or crossing package boundaries.
