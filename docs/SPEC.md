# Core Spec

> Spec for the core Module. Surfaces vary, core Interface stays same. No code shapes / flags / file details — Interfaces + flow only. Prototype is disposable, no backward compat.

## Modules, Interfaces, Seams, Adapters

Vocabulary: **Module** = interface + implementation. **Interface** = everything a caller must know (signature + invariants + errors). **Seam** = where Interface lives. **Adapter** = concrete thing satisfying an Interface at a Seam. **Depth** = behaviour per Interface. **Leverage** = N callers/tests per one Interface. **Locality** = change stays in one place.

- **Gateway Module** — Interface: MCP Server (`list_devices`, `read`, `bash`, `edit`, `write` as Tools). Implementation: routes to DeviceConnection.
- **DeviceHost Module** — Interface: `Tool.execute(toolCallId, params, signal?) -> ToolCallResult` + `describe() -> DeviceInfo`. Implementation: loads Tools, runs as OS user.
- **DeviceConnection Interface** (Seam: Gateway <-> Device) — Deep Module: `describe()` + `call(ToolCallInput)`. Adapters: WebSocket channel adapter, HTTP adapter. Same caller, N transports.
- **Tools are Pi built-ins.** `read / bash / edit / write` execute via Pi's `createCodingTools` in the shell adapter. Core keeps only wire types, no Tool interface.
- **Auth Seam** (Gateway <-> identity) — Adapter: Better Auth + `@better-auth/mcp`. Gateway trusts only verified JWT `sub`/`azp`.

Seam decision: put the Seam at `DeviceConnection`. Everything that varies (Cloudflare DO vs plain WS relay, HTTP vs Tailscale/frp/Tunnel, Worker vs Node gateway) sits in Adapters behind it. Locality: transport quirks don't leak into MCP logic.

## Data

- **Device**: `id, name, platform, tools[]`, `ownerId = JWT sub`. No `cwd`. Default root = home dir of OS user running daemon.
- No grants now. Authenticated client (any `azp`) sees all devices where `ownerId == sub`. Access model deferred for later study.

Tool behaviour comes from Pi built-ins (`read / bash / edit / write`). Core owns wire shapes only; the host shell reuses Pi's `createCodingTools` and maps its result to `ToolCallResult`. Core has no tool definitions.

## ToolCall (Pi wire shape)

- **`ToolCallInput`**: `{ id: uuid, name: "read"|"bash"|"edit"|"write", arguments: object }`
  - `read {path, offset?, limit?}`, `bash {command, timeout?}`, `edit {path, edits:[{oldText,newText}]}`, `write {path, content}`
- **`ToolCallResult`**: `{ content: [ {type:"text", text} | {type:"image", data, mimeType} ][], structuredContent?, isError? }`
  Matches Pi / MCP. Keep `structuredContent` + `isError` (bash non-zero exit = `isError:true` with output preserved).

## Internal protocol (Gateway <-> Device)

Transport-agnostic messages, same RPC over WS or HTTP:

```
device  -> gateway: { type:"hello", info: DeviceInfo }
gateway -> device:  { type:"call", call: ToolCallInput }
device  -> gateway: { type:"result", id, result: ToolCallResult }
gateway -> device:  { type:"cancel", id }
```

One live channel per device. New replaces old, in-flight fails, never replayed. `hello.id` must match authenticated device id.

## External MCP

- Discovery: OAuth protected resource, JWKS verify per request
- `list_devices() -> [{id, name, platform, online}]` — `online` = `describe()` succeeds
- `read / bash / edit / write {device: id, ...toolArgs} -> ToolCallResult`

Tools exposure is static 4 now. A device host may later run non-Pi tools (`screenshot`, `location`) via same Tool Interface. Gateway would then union `describe().tools` per owner on each `tools/list` instead of static registration. Clients never define tools; server always advertises — discovery via `tools/list`, not client injection.

## Flows

1. **Pair:** Sign in -> setup token (single-use, TTL) -> device presents key+name -> gateway creates Device owned by `sub` -> device stores credential -> opens channel -> `hello` -> online
2. **Reconnect:** Open channel with stored credential -> verify -> replace old socket -> `hello`
3. **List:** OAuth client -> `list_devices` -> all `ownerId==sub` devices -> `describe()` each -> online flags
4. **Call:** `tools/call` -> owner check -> `DeviceConnection.call(ToolCallInput)` -> DeviceHost executes Tool -> result back
5. **Revoke device:** Delete record -> close channel -> device clears credential

## Auth (delegated)

Better Auth handles user auth (email/social/magic-link/passkey), sessions, MCP OAuth 2.1 server (`@better-auth/mcp`), PKCE, dynamic registration, consent. Gateway verifies JWT via JWKS, extracts `sub`/`azp`. Device credential is separate long-lived hashed token for WS connect. No custom user auth code.

## Errors (explicit, boundary-mapped)

Errors defined in core as typed union. No string throws.

- `DeviceUnavailable` — no device with id owned by sub
- `DeviceOffline` — describe/call fails, socket closed, timeout
- `IdentityMismatch` — hello.id != authenticated id
- `InvalidWire` — zod fails ToolCallInput / protocol message
- `ToolExecution` — Pi threw, mapped to `ToolCallResult` with `isError:true` + content
- `AuthFailed` — JWT verify fails, handled by `requireMcpAuth` -> 401

Adapters map shell errors (fetch fail, WS close, Pi throw) to these ids. Gateway maps them to MCP codes (-32003 denied, -32004 not-found, -32602 invalid args).

## Deferred / Out of core now

- Access model (per-app/per-device/per-tool)
- Path policy, cwd concept
- Plugin API (adapters are implementation variants; don't build a plugin system)
- Surfaces, installers, flags, file layout
