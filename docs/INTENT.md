# Intent (working document)

Status: ephemeral source of truth. Replace later with PRODUCT.md and ARCHITECTURE.md. Old docs are not authoritative.

Updated: 2026-11-08

## Product intent

- One central place to connect devices, later other resources, and expose them as MCP to any AI or agent.
- Connect a device once; use it from any MCP client or AI surface.
- Seamless for non-developers, fast for developers.
- Gateway owns auth, MCP, users, devices, and routing.
- Host executes tools on the real machine. Gateway never executes host tools.
- Gateway-to-device transport is abstract and platform-agnostic. Current adapter: Durable Object WebSocket. Future: HTTP, Tailscale, or tunnel behind the same seam.
- GUI host, dashboard, apps, and other resources are future intentions, not current commitments.

## Non-negotiables

- No fake devices, seed devices, fixtures, or demo data in production paths.
- No auth bypasses or stubs.
- No verification theater. No doc cross-checks, tamper counts, receipts, or browser gates.
- Docs must separate current from future or not built.
- Ownership is server-side. Device hello never declares owner.
- Device credentials are scoped to the device channel, not user sessions.
- Code is disposable. Prefer deletion and simplification over compatibility.
- No comments in code.
- Never hand-write what an official initializer, scaffold, or generator can produce. Use the generator, then edit only product logic. Verify current docs and versions first.

## Current scope

One minimal vertical slice:

1. Gateway API: Cloudflare Worker, Better Auth, D1 plus Drizzle, MCP endpoint, Durable Object device channel.
2. Host package: Pi tools plus outbound WebSocket to gateway. Reused by CLI now and a GUI host later.
3. CLI: authenticate user, run device authorization, register device, store credential, run host.

## Auth boundaries

- User: Better Auth email and password, plus device authorization for the CLI.
- Device: separate scoped token, hashed in D1, used only for the device WebSocket.
- MCP client: Better Auth MCP OAuth, dynamic client registration, JWT.

## Package boundaries

- core: wire types, DeviceConnection, errors, tool names. No registry, no fake.
- host: Pi executor and gateway connection. Must not import gateway.
- cli: thin wrapper over host. No UI.
- gateway: Worker only. Must not import host or Pi.

## Delegation

Subagents own one workstream or package. They may inspect implementation details. They must ask before changing contracts or crossing package boundaries. No fake or stub shortcuts.

## Contracts

- `ToolDefinition`: `{ name, description, inputSchema }`. Names are not hardcoded.
- `DeviceInfo`: `{ id, name, platform, tools: ToolDefinition[] }`. No owner.
- `ToolCallInput`: `{ id, name, arguments }`.
- `ToolCallResult`: `{ content, structuredContent?, isError? }`.
- `DeviceConnection`: `describe()` plus `call(input, signal?)`.
- Core seam errors: device auth rejected, identity mismatch, offline, invalid wire, tool not found, tool execution.
- Service errors such as not found, access denied, database, and MCP auth stay in the gateway application layer.
- Wire messages: `hello`, `tools`, `call`, `result`, `cancel`. `tools` carries `{ tools, revision }` and replaces the connected device's tool snapshot with a monotonic revision.
- Host exposes `createDeviceHost`, `startMcpSupervisor`, and `connectDevice`.
- Gateway owns user auth, device records, owner checks, MCP, and routing.
- Device token is separate from user session and scoped to the device WebSocket.

## Workstreams

- W0 Reset: delete old surfaces, scripts, stale tests; scaffold packages; root config.
- W1 Core: wire protocol, DeviceConnection, errors, tool names.
- W2 Host: Pi executor and gateway WebSocket connector.
- W3 Gateway auth and data: Worker, Better Auth, D1 plus Drizzle, device registration, auth pages.
- W4 Gateway device channel: Durable Object session, DeviceConnection adapter, device WebSocket route.
- W5 Gateway MCP: tools list and call, JWT verification, owner routing.
- W6 CLI: signup or login, device authorization, register device, store credential, run host.
- W7 Integration: real CLI host to real Worker, external MCP call, boundary fixes, demo commands.

Each workstream owns its package and files. Ask before changing contracts or crossing boundaries.

## Future, not built

GUI host, dashboard or web app, apps, other resource types, HTTP or tunnel transport adapter, Node gateway, CIMD, QR pairing.
