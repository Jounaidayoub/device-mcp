# Gateway-side Code Mode

Status: current implementation (Phase 2). Separates current behavior from future/not-built items per `docs/INTENT.md`.

## Current implementation

### Single fixed MCP tool (`codemode`)

`tools/list` on `/mcp` always exposes a single `codemode` tool (`{ code: string }`), even when zero devices are online. This keeps the MCP tool surface stable across device connects/disconnects and allows models to chain multi-device operations in a single turn.

### `CodeSandbox` seam

Execution is isolated behind a thin `CodeSandbox` interface so the underlying JS engine can be swapped without changing MCP wiring. The current adapter runs [Psychoscript](https://github.com/anomalyco/psychoscript) (`psychoscript` + `acorn`), a pure-JS confined interpreter with no `eval`, `new Function`, `worker_threads`, or Node-only `vm` dependencies, allowing the same gateway code to run on both Cloudflare Workers (`workerd`) and self-hosted Node/Bun.

### Multi-device sandbox globals

Every `codemode` execution receives three host globals:

- `devices()`: returns all registered active devices for the authenticated user (`id`, `name`, `platform`, `online`, `toolCount`, and per-namespace tool counts).
- `search(query?, opts?)`: progressive tool discovery with BM25 field-weighted ranking, supporting `device`, `namespace`, `limit`, and `offset` filters (in both `search(query, opts)` and `search(opts)` forms). Returns callable expressions, compact TypeScript signatures, descriptions, and owning devices.
- `device(idOrName)`: resolves an online device by `id` or unique display `name` and returns a callable object exposing both direct tool names (e.g. `device("laptop").bash(...)`, `device("laptop").browse_tabs(...)`) and grouped namespace objects (e.g. `device("laptop").browse.tabs(...)` when tools share a `.`, `__`, or multi-tool `_` prefix).

### Image and binary passthrough

When a device tool returns `{ type: "image", data, mimeType }` content blocks (for example browser screenshots), the runtime captures those image blocks out-of-band and attaches them directly to the MCP `ToolCallResult.content` array. The JS script receives lightweight metadata (`{ type: "image", mimeType, captured: true, index }` or `{ text, images }`) so base64 payloads are not dumped into text output.

### Safety, execution limits, and known limitations

- `timeoutMs`: wall-clock execution timeout (default `30_000` ms). Invalid limit values (such as `timeoutMs: 0`) are caught at sandbox initialization and returned as structured error results rather than uncaught exceptions.
- `maxToolCalls`: maximum device tool invocations per script run (default `25`).
- `maxOutputBytes`: maximum retained output/log bytes (default `65_536` bytes).
- `AbortSignal`: outer HTTP request aborts and sandbox-level call aborts are combined and forwarded to `Device.call(...)`, triggering `cancelCall` on the underlying `DeviceChannel`.
- **Known limitation on Cloudflare Workers (`workerd`)**: `psychoscript@0.2.1` enforces `timeoutMs` via wall-clock checks and does not expose an independent bytecode step/instruction limit. Because Cloudflare `workerd` freezes `Date.now()` / `performance.now()` between I/O operations as a Spectre mitigation, a pure synchronous infinite loop with no awaited I/O will not advance the wall clock and is instead bounded by the Cloudflare Worker CPU time limit. Async waits and tool-call loops advance the clock normally and are interrupted by `timeoutMs` and `AbortSignal`.

### Budgeted tool description

The `codemode` tool description is rendered with a ~2,000-token inline budget:

- Lists online devices (and offline count) with platforms, tool counts, and namespaces.
- Lists all tool namespaces with tool counts and fills the remaining budget round-robin with compact 1-line signatures.
- Explicitly states whether the inline catalog is **complete** or **partial** (instructing the model to call `search(...)` before using unlisted tools and never guess tool names).
- Includes the `search(...)` signature and two short examples (discovery and cross-device chaining).

## Repository layout

- `packages/gateway/src/mcp/tools.ts` — single `codemode` MCP `ToolSpec` builder (`buildTools`).
- `packages/gateway/src/mcp/router.ts` and `packages/gateway/src/mcp/serve.ts` — `/mcp` Hono route and `McpServer` Streamable HTTP wiring.
- `packages/gateway/src/mcp/devices.ts` — `loadUserDevices`, `resolveDevice`, and `DeviceChannel` RPC adapter with abort cancellation.
- `packages/gateway/src/mcp/codemode/sandbox.ts` — `CodeSandbox` interface and `createPsychoscriptSandbox` adapter.
- `packages/gateway/src/mcp/codemode/runtime.ts` — multi-device sandbox globals (`devices`, `search`, `device`), limit enforcement, error/abort propagation, and image passthrough.
- `packages/gateway/src/mcp/codemode/search.ts` — progressive discovery index and BM25 ranker.
- `packages/gateway/src/mcp/codemode/catalog.ts` — budgeted tool description renderer and complete/partial guidance.
- `packages/gateway/src/mcp/codemode/namespace.ts` — tool namespace inference and grouping.
- `packages/gateway/src/mcp/codemode/schema.ts` — JSON Schema to compact TypeScript signature formatter.
- `packages/gateway/test/codemode.test.ts` — unit, regression, and end-to-end `/mcp` + `DeviceChannel` tests in `workerd`.

## Future / not built

- Runtime MCP `notifications/tools/list_changed` delta updates when devices connect, disconnect, or change tool catalogs mid-session.
- Durable/resumable long-running script suspension (`program.suspend` / `resume`) across requests.
- Host-side or per-tool approval hooks and policy gates inside `codemode`.
- Alternative `CodeSandbox` backends (e.g. QuickJS-WASM or Cloudflare Dynamic Worker isolates).

## Upstream references

- [OpenCode `@opencode/codemode`](https://github.com/anomalyco/opencode/blob/dev/packages/codemode/README.md) — pure-JS Code Mode runtime, BM25 tool search, and budgeted catalog/instructions design.
- [Psychoscript](https://github.com/anomalyco/psychoscript) — confined, pure-JS interpreter powering the sandbox.
- [Pi `@earendil-works/pi-codemode`](https://github.com/earendil-works/pi/blob/main/packages/codemode/README.md) — QuickJS-WASM Code Mode sandbox and image passthrough patterns.
- [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode/) / [Code Mode MCP](https://blog.cloudflare.com/code-mode-mcp/) / [Cloudflare Agents Code Mode Guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) — original Code Mode pattern for MCP servers.
