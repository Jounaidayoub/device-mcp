# Gateway-side Code Mode

Status: current implementation.

## Runtime

Code Mode lives in the project-agnostic workspace package `@device-mcp/codemode` (`packages/codemode`) with zero knowledge of devices, Cloudflare Workers, Hono, or MCP. It wraps [`@opencode/codemode`](https://github.com/anomalyco/opencode/blob/dev/packages/codemode/README.md) (MIT, pure JS: `acorn` + `effect`) and hides `effect` behind `Effect.runPromise(...)` at the package boundary so the gateway and the rest of the repo never touch `effect`.

- **Input**: generic `ToolEntry` items (`CallableTool` and nested `ToolNamespace` groups) plus `CodeModeOptions` (`tokenBudget`, `timeoutMs`, `maxToolCalls`, `maxOutputBytes`).
- **Output**: a single `CodeModeTool` (`{ definition: ToolDefinition, execute(code, signal?) }`) exposing `tools` and `search(...)` inside `@opencode/codemode`'s confined pure-JS interpreter (no `eval`, `new Function`, `worker_threads`, or Node-only `vm`). It runs on Cloudflare Workers (`workerd`) and self-hosted Node/Bun.

## Gateway adapter and `codemode` tool

The gateway adapter turns devices into generic entries: a pinned root `list_devices` tool plus one namespace per online device. Namespaces use the device's unique display name when usable, otherwise its `id`, and include platform/id metadata in the description. `bash`, `read`, `edit`, `write`, and `mcp_instructions` are pinned so they stay inline when the tool catalog is partial. The single `codemode` tool is exposed on `/mcp` even when no devices are online, keeping `tools/list` stable.

Each execution receives two host globals from `@opencode/codemode`:

- `tools`: a lazy namespace trie over all provided tools and namespaces, supporting `Object.keys(tools)`, exact bracket notation such as `tools["my-node"]["my-tool"](...)`, and the `tools.search(...)` alias. Calling a missing path or a namespace directly returns a structured `UnknownTool` diagnostic with BM25 suggestions.
- `search(query | opts)`: progressive tool discovery with BM25 field-weighted ranking over `name`, `namespace`, `description`, `namespaceDescription`, and `parameters`, plus `namespace`, `limit`, and `offset` filters. Each result's `path` is the complete call expression to write as code.

## Using `codemode`

`codemode` accepts a non-empty `code` string containing plain JavaScript. Imports, `fetch`, direct filesystem access, and timers (`setTimeout`/sleep) are unavailable; all external access goes through `tools`. Send code exactly as written with no code fence or JSON wrapper, preserve exact paths and signatures including bracket notation, use an explicit `return` (otherwise the final top-level expression becomes the result), and await every call whose completion matters. Run independent calls concurrently with `await Promise.allSettled(...)`.

- Start with `await tools.list_devices()` to see device namespaces, online status, tool counts, and the optional `{ device }` filter.
- Discover tools with `search(query)` or `search({ namespace })`, and use search instead of guessing when the inline catalog is partial. Write each result's `path` expression as code, never as a key like `tools[path]`.
- If a device namespace exposes `mcp_instructions`, call `await tools.<namespace>.mcp_instructions({})` for local MCP server metadata (`hasInstructions`) or `await tools.<namespace>.mcp_instructions({ server })` for one server's instructions.
- Tool output may be truncated or spilled; prefer explicit `return` values and avoid dumping large data.

## Behavior

### Budgeted description and guidance

The `codemode` tool description is rendered with a ~2,000-token inline budget (`tokenBudget`):

- Includes plain-JS-only, no-code-fence, no-JSON-wrapper, boundary (`import`/`fetch`/`fs`/`setTimeout` unavailable), exact-path/bracket, explicit-`return`, and `Promise.allSettled` concurrency guidance.
- Lists every namespace with tool counts and fills the remaining budget round-robin with compact 1-line signatures, always including pinned tools first.
- When the inline catalog is complete, states `"The catalog is complete. Do not guess tool names."` and omits `search(...)`.
- When partial, includes `SEARCH_SIGNATURE` and warns that each result's `path` is a call expression to write as code, never `tools[path]`.

Static gateway instructions (`GATEWAY_INSTRUCTIONS`) are sent as MCP server `instructions` in `initialize` for clients that consume them. Clients that drop server instructions still receive `CODE_MODE_USAGE_HINT` appended to the `codemode` description. The static guide has no device names, catalogs, counts, or runtime limits, and covers `list_devices`, `search`, `mcp_instructions`, explicit `return`, and `Promise.allSettled`.

### Image and binary passthrough

When a tool returns `{ type: "image", data, mimeType }` content blocks (for example browser screenshots), `@device-mcp/codemode` captures them out-of-band per run and attaches them directly to the final `ToolCallResult.content`. The script sees lightweight metadata (`{ type: "image", mimeType, captured: true, index }` or `{ text, images }`) so base64 payloads are not dumped into text output. Captured image data is also replaced with lightweight references in `structuredContent`.

### Catalog updates

Device tool catalogs can change while connected. See [host.md](host.md) for host catalog watching/reload and gateway snapshot mechanics, and [configuration.md](configuration.md) for `GATEWAY_CATALOG_NOTICES`. When an online device's tools change, the next `codemode` result can append a short informational changed-catalog hint; hints never cross device owners.

## Interpreter limits and options

`CodeModeOptions` and gateway environment overrides are documented in [configuration.md](configuration.md).

- `timeoutMs`: wall-clock execution timeout (default `120000` ms). Invalid limit values such as `timeoutMs: 0` are caught at initialization and returned as structured `ExecutionFailure` diagnostics rather than uncaught exceptions.
- `maxToolCalls`: maximum tool invocations per script run (default `25`).
- `maxOutputBytes`: maximum retained output and log bytes (default `65536` bytes); truncation appends `[output truncated]`.
- `tokenBudget`: inline `codemode` tool description budget (default `2000` tokens).
- `AbortSignal`: caller aborts and timeout interruptions cancel the Effect fiber and abort the underlying tool's `AbortSignal`, triggering `cancelCall` on the gateway's device channel.
- **Known limitation on Cloudflare Workers (`workerd`)**: `@opencode/codemode` enforces `timeoutMs` with wall-clock checks and no independent bytecode step limit. Because `workerd` freezes `Date.now()` and `performance.now()` between I/O operations as a Spectre mitigation, a pure synchronous infinite loop with no awaited I/O does not advance the wall clock and is bounded by the Worker CPU time limit instead. Async waits and tool-call loops advance the clock normally and are interrupted by `timeoutMs` and `AbortSignal`.

## Results

Successful execution returns text content assembled from captured logs (if any), the serialized return/final value (if defined), warnings (if any), and `[output truncated]` when output was truncated. Captured images are appended as `image` content blocks.

Failed execution returns `isError: true` with `<kind>: <message>`, optional suggestions, captured logs, and `[output truncated]` when applicable. `TimeoutExceeded` failures also include up to the last 10 completed tool calls with `OK`/`ERR` status and previews under `Partial results before timeout:`. Invalid input or aborted execution returns a structured error (`InvalidToolInput`, `ExecutionFailure`, or `Aborted`) instead of throwing.

## References

- [Configuration](configuration.md) — environment variables and overrides.
- [Host MCP catalog and live updates](host.md) — catalog reload and gateway update behavior.
- [OpenCode `@opencode/codemode`](https://github.com/anomalyco/opencode/blob/dev/packages/codemode/README.md) — pure-JS Code Mode runtime (`Tool`, `Namespace`, `CodeMode`, BM25 search, self-correcting errors).
- [Psychoscript](https://github.com/anomalyco/psychoscript) — confined, pure-JS interpreter extracted from OpenCode Code Mode.
- [Pi `@earendil-works/pi-codemode`](https://github.com/earendil-works/pi/blob/main/packages/codemode/README.md) — QuickJS-WASM Code Mode sandbox and image passthrough patterns.
- [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode/) / [Code Mode MCP](https://blog.cloudflare.com/code-mode-mcp/) / [Cloudflare Agents Code Mode Guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) — original Code Mode pattern for MCP servers.
