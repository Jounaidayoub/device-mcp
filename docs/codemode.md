# Gateway-side Code Mode

Status: current implementation (Phase 2). Separates current behavior from future/not-built items per `docs/INTENT.md`.

## Current implementation

### Project-agnostic `@device-mcp/codemode` package

Code Mode lives in its own ultra-thin, project-agnostic workspace package (`packages/codemode`, `@device-mcp/codemode`) with zero knowledge of devices, Cloudflare/Workers, Hono, or MCP. It wraps [`@opencode/codemode`](https://github.com/anomalyco/opencode/blob/dev/packages/codemode/README.md) (MIT, pure JS: `acorn` + `effect`) and hides `effect` completely behind `Effect.runPromise(...)` at the package boundary so `gateway` and the rest of the repo never touch `effect`.

- **Input**: a generic list of `ToolEntry` items (`CallableTool` and nested `ToolNamespace` groups) plus `CodeModeOptions` (`tokenBudget`, `timeoutMs`, `maxToolCalls`, `maxOutputBytes`).
- **Output**: a single `CodeModeTool` (`{ definition: ToolDefinition, execute(code, signal?) }`) exposing `tools` and `search(...)` inside `@opencode/codemode`'s confined pure-JS interpreter (no `eval`, `new Function`, `worker_threads`, or Node-only `vm`), running cleanly on both Cloudflare Workers (`workerd`) and self-hosted Node/Bun.

### Thin gateway device adapter (`packages/gateway/src/mcp/tools.ts`)

`packages/gateway/src/mcp/tools.ts` is the only place that knows about devices:

- Adapts `UserDevices` into generic `ToolEntry[]`: a pinned root `list_devices` tool plus one `ToolNamespace` per online device (keyed by unique display name or device `id`, with platform/id metadata in the namespace description).
- Pins `bash`, `read`, `edit`, `write`, and `mcp_instructions` per device so their catalog lines stay inline even when the catalog is partial. `mcp_instructions` is a host-provided tool present whenever that device has proxied local MCP servers: its description lists the server names, `{}` returns per-server metadata with `hasInstructions`, and `{server}` returns that server's instructions when published.
- Passes those entries into `createCodeModeTool(...)` and exposes the single `codemode` tool on `/mcp` — even when zero devices are online, keeping `tools/list` permanently stable.

### Sandbox globals and self-correcting errors (delegated to `@opencode/codemode`)

Every `codemode` execution receives two host globals provided by `@opencode/codemode`:

- `tools`: a lazy namespace trie over all provided tools and namespaces (supporting `Object.keys(tools)`, exact bracket notation like `tools["my-node"]["my-tool"](...)`, and `tools.search(...)` alias). Calling a missing path or calling a namespace directly throws a structured `UnknownTool` diagnostic with BM25 "Did you mean...?" suggestions.
- `search(query | opts)`: progressive tool discovery with BM25 field-weighted ranking (`name`, `namespace`, `description`, `namespaceDescription`, `parameters`), supporting `namespace`, `limit`, and `offset` filters. Each result's `path` is the complete call expression to write as code.

### Image and binary passthrough

When any tool returns `{ type: "image", data, mimeType }` content blocks (such as browser screenshots), `@device-mcp/codemode` captures those blocks out-of-band per run ID and attaches them directly to the final `ToolCallResult.content` array. The JS script receives lightweight metadata (`{ type: "image", mimeType, captured: true, index }` or `{ text, images }`) so base64 payloads are never dumped into text output.

### Safety, execution limits, and known limitations

- `timeoutMs`: wall-clock execution timeout (default `120_000` ms). Invalid limit values (such as `timeoutMs: 0`) are caught at initialization and returned as structured `ExecutionFailure` diagnostics rather than uncaught exceptions.
- `maxToolCalls`: maximum tool invocations per script run (default `25`).
- `maxOutputBytes`: maximum retained output/log bytes (default `65_536` bytes).
- `AbortSignal`: caller aborts and timeout interruptions cancel the Effect fiber and abort the underlying tool's `AbortSignal` (triggering `cancelCall` on `DeviceChannel` in the gateway).
- **Known limitation on Cloudflare Workers (`workerd`)**: `@opencode/codemode` enforces `timeoutMs` via wall-clock checks without an independent bytecode step limit. Because Cloudflare `workerd` freezes `Date.now()` / `performance.now()` between I/O operations as a Spectre mitigation, a pure synchronous infinite loop with no awaited I/O will not advance the wall clock and is instead bounded by the Cloudflare Worker CPU time limit. Async waits and tool-call loops advance the clock normally and are interrupted by `timeoutMs` and `AbortSignal`.

### Static gateway guide

`packages/gateway/src/mcp/guide.ts` holds static usage instructions with no device names, catalogs, counts, or runtime limits. Devices go online and offline independently, so the guide is never regenerated per request; it persists in client context.

- `serveMcp` passes `GATEWAY_INSTRUCTIONS` as the MCP server `instructions` (`McpServer` options), delivered in `initialize` for clients that consume server instructions.
- Clients that drop MCP server instructions still see `CODE_MODE_USAGE_HINT` appended to the `codemode` tool description, keeping the existing base guidance and catalog intact. The hint points to `list_devices`, `search(query)` / `search({ namespace })`, the partial-catalog search rule, and optional `tools.<namespace>.mcp_instructions({})`.
- The guide covers: `codemode` exposes devices and their tools; start with `tools.list_devices()` for namespaces and online status; discover tools with `search(...)` and never guess tool names (use search when the catalog is partial); if a device's namespace exposes `mcp_instructions`, call it inside codemode as `await tools.<namespace>.mcp_instructions({})` to list local MCP servers or `await tools.<namespace>.mcp_instructions({ server })` to read one server's instructions; output may be truncated or spilled; use an explicit `return` and `await Promise.allSettled(...)`.

### Budgeted tool description and LLM guidance

The `codemode` tool description is rendered with a ~2,000-token inline budget:

- Includes explicit plain-JS-only, no-code-fence, no-JSON-wrapper, boundary (`import`/`fetch`/`fs`/`setTimeout` unavailable), exact-path/bracket preservation, explicit `return`, and `Promise.allSettled` concurrency rules.
- Lists every namespace with tool counts and fills the remaining budget round-robin with compact 1-line signatures rendered by `@opencode/codemode` (always including `pinned` tools first).
- When the inline catalog is **complete**, states `"The catalog is complete. Do not guess tool names."` and omits `search(...)` from the description.
- When **partial**, includes `SEARCH_SIGNATURE` and warns that each result's `path` is a call expression to write as code (never `tools[path]`).

### Hot-reloaded device catalogs and ephemeral hints

- The host watches its MCP config and upstream `tools.listChanged`, keeps a live catalog, removes dead server tools immediately, drains in-flight calls before closing replaced/removed servers, and sends `hostChanged` with the full `DeviceInfo` when its tool list changes. The device Durable Object stores the updated snapshot and pending notice token together in one atomic write.
- Every `/mcp` request loads fresh device tools and the pending notice in one Durable Object RPC/storage read, so `tools/list`, `list_devices`, `search(...)`, `mcp_instructions`, and tool calls see the updated catalog on the next request without a D1 migration or stateful MCP session.
- When an online device's tools change, the next `codemode` result appends a short informational hint for up to three changed devices (sorted, sanitized/truncated display names) plus an overflow summary. The hint notes the catalog change and current tool count, and lists available discovery paths (`await tools.list_devices()`, `search({ namespace })`, and conditionally `tools.<namespace>.mcp_instructions({})` when the device snapshot exposes that tool) without dictating steps. Clearing compares the shown notice token so a newer catalog change is not swallowed, and hints never cross device owners.
- `GATEWAY_CATALOG_NOTICES` (default `true`) disables the hint without disabling catalog updates.
- The gateway remains stateless legacy Streamable HTTP and does not send MCP protocol `notifications/tools/list_changed`.

### Runtime configuration

Precedence is package default < environment variable < explicit per-call/method option. Gateway env values are parsed and validated at request/config read time; invalid values fail with a configuration error. There are no per-request query overrides for limits.

The tuning variables below have package defaults and the same defaults in `wrangler.jsonc` `vars`; setting them in the Worker environment is optional and only needed to override a default. `packages/gateway/.dev.vars.example` contains only the required `BETTER_AUTH_SECRET=` placeholder, with no value or generated secret. `BETTER_AUTH_SECRET` is a required secret with no default and must be supplied locally in `.dev.vars` and in deployment (for example with `wrangler secret put`). `PUBLIC_GATEWAY_URL` is optional: when unset, blank, or whitespace-only it uses the incoming request origin; a configured value is trimmed and a trailing slash is stripped.

Gateway Worker auth env vars:

- `BETTER_AUTH_SECRET` (required, no default): Better Auth signing secret; set via Wrangler secret (or local `.dev.vars`), never commit a real value.
- `PUBLIC_GATEWAY_URL` (optional, default request origin): public base URL for Better Auth and OAuth/MCP metadata. Unset, blank, or whitespace-only values use the incoming request origin; configured values are trimmed and a trailing slash is stripped. Set it when the public URL differs from the request origin.

Gateway Worker tuning env vars (`packages/gateway/src/env.ts`, `wrangler.jsonc` vars, optional `.dev.vars` overrides):

- `CODEMODE_TIMEOUT_MS` (default `120000`): passed to `buildTools` as `CodeModeOptions.timeoutMs`.
- `CODEMODE_MAX_TOOL_CALLS` (default `25`): passed as `CodeModeOptions.maxToolCalls`.
- `CODEMODE_MAX_OUTPUT_BYTES` (default `65536`): passed as `CodeModeOptions.maxOutputBytes`.
- `CODEMODE_TOKEN_BUDGET` (default `2000`): passed as `CodeModeOptions.tokenBudget`.
- `GATEWAY_DEVICE_CALL_TIMEOUT_MS` (default `120000`): timeout passed from `loadUserDevices` to `DeviceChannel.callTool` and used as the DO fallback. The effective value is derived as `max(configured, CODEMODE_TIMEOUT_MS)` so a device tool call never times out before the enclosing Code Mode script timeout; an explicit per-call `callTool(input, timeoutMs)` argument still overrides it.
- `GATEWAY_SOCKET_STALE_THRESHOLD_MS` (default `75000`): active-socket staleness threshold read by `DeviceChannel` (`selectActiveSocket`) when checking online state and routing calls. Keep this greater than the host heartbeat `DEVICE_MCP_PING_INTERVAL_MS + DEVICE_MCP_PONG_TIMEOUT_MS` (defaults `30000 + 10000 = 40000 < 75000`).
- `GATEWAY_ONLINE_PROBE_TIMEOUT_MS` (default `1500`): timeout used by `GET /devices` when probing each device Durable Object for online state.
- `GATEWAY_CATALOG_NOTICES` (default `true`): controls the ephemeral `codemode` result hint for changed device catalogs.

Host/CLI env vars (read by `device-mcp run` in `packages/cli/src/config.ts`):

- `DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES` (default `65536`): passed to `createDeviceHost` `maxInlineOutputBytes` (positive integer).
- `DEVICE_MCP_SPILL_DIR` (default `<os tmpdir>/device-mcp-output`): passed to `createDeviceHost` `spillDir`; must be a non-empty path when set.
- `DEVICE_MCP_CWD` (default process cwd): passed to `createDeviceHost` `cwd` for Pi tools.
- `DEVICE_MCP_PING_INTERVAL_MS` (default `30000`) and `DEVICE_MCP_PONG_TIMEOUT_MS` (default `10000`): passed to `connectDevice` heartbeat options (positive integers). CLI validation requires `pingIntervalMs + pongTimeoutMs < gateway stale threshold` (`GATEWAY_SOCKET_STALE_THRESHOLD_MS` when present in the host environment, otherwise the gateway default `75000`); otherwise startup fails with a clear error.
- `DEVICE_MCP_CONFIG_DIR`: overrides the app config directory (default `<OS app config>/device-mcp`); `credential.json` and `mcp.json` are resolved under this directory.

## Repository layout

- `packages/codemode/src/types.ts` — generic `CallableTool`, `ToolNamespace`, `ToolEntry`, `CodeModeOptions`, and `CodeModeTool` contracts.
- `packages/codemode/src/catalog.ts` — budgeted tool description renderer and complete/partial LLM guidance.
- `packages/codemode/src/index.ts` — thin `@opencode/codemode` wrapper (`createCodeModeTool`), Effect boundary, and out-of-band image passthrough.
- `packages/codemode/test/codemode.test.ts` — generic unit, search, self-correcting error, catalog, isolation, limit, and image tests (`node --test`).
- `packages/gateway/src/env.ts` — gateway env types, defaults, positive-integer validation, and derived runtime configuration.
- `packages/gateway/src/mcp/tools.ts` — thin gateway adapter mapping `UserDevices` to `ToolEntry[]` (`list_devices` + per-device namespaces) and wrapping `createCodeModeTool` for `serveMcp`.
- `packages/gateway/src/mcp/router.ts` and `packages/gateway/src/mcp/serve.ts` — `/mcp` Hono route and `McpServer` Streamable HTTP wiring, including static `instructions`.
- `packages/gateway/src/mcp/guide.ts` — static `GATEWAY_INSTRUCTIONS` and `CODE_MODE_USAGE_HINT` with no dynamic device or catalog data.
- `packages/gateway/src/mcp/devices.ts` — `loadUserDevices`, `resolveDevice`, and `DeviceChannel` RPC adapter with abort cancellation.
- `packages/gateway/test/codemode.test.ts` — gateway `/mcp` and end-to-end `DeviceChannel` integration tests in `workerd`.

## Future / not built

- Runtime MCP `notifications/tools/list_changed` protocol delivery to already-connected MCP clients when devices connect, disconnect, or change tool catalogs mid-session (catalog updates and ephemeral `codemode` hints are current behavior; MCP protocol notifications are not built).
- Durable/resumable long-running script suspension (`program.suspend` / `resume`) across requests.
- Host-side or per-tool approval hooks and policy gates inside `codemode`.

## Upstream references

- [OpenCode `@opencode/codemode`](https://github.com/anomalyco/opencode/blob/dev/packages/codemode/README.md) — pure-JS Code Mode runtime (`Tool`, `Namespace`, `CodeMode`, BM25 search, self-correcting errors).
- [Psychoscript](https://github.com/anomalyco/psychoscript) — confined, pure-JS interpreter extracted from OpenCode Code Mode.
- [Pi `@earendil-works/pi-codemode`](https://github.com/earendil-works/pi/blob/main/packages/codemode/README.md) — QuickJS-WASM Code Mode sandbox and image passthrough patterns.
- [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode/) / [Code Mode MCP](https://blog.cloudflare.com/code-mode-mcp/) / [Cloudflare Agents Code Mode Guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) — original Code Mode pattern for MCP servers.
