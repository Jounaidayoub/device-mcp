# Host MCP supervision and live catalog updates

Status: current implementation.

## Local MCP server supervision

`startMcpSupervisor` in `packages/host/src/mcp.ts` keeps local MCP servers running as a live registry instead of a startup snapshot.

- Configured servers are read from `mcp.json` (`<configDir>/device-mcp/mcp.json`) through the CLI's validated reader. Servers are ordered deterministically by name.
- The CLI watches `mcp.json` with an owned content-snapshot polling loop, debounces bursts of change events, and also serializes reloads. The baseline content snapshot is captured before the initial load, so writes immediately after startup are not missed. `SIGHUP` triggers an explicit reload instead of exiting.
- Each reload reads and validates the whole config. A malformed config reports an error and keeps the current running snapshot untouched.
- Servers are diffed by name and normalized config signature (`command`, sorted `env`, `cwd`). Unchanged servers stay running; new servers are started; changed servers start a replacement and swap only after connect and `tools/list` succeed.
- A failed swap of a running server reports the error and keeps the old instance. A failed new server is skipped and reported. Removing or disabling a server removes its tools from the snapshot.
- Replaced and removed servers drain in-flight calls before closing, up to a configurable grace timeout, then close.
- A server process that exits unexpectedly has its tools removed immediately and its error reported. It is retried on the next config change, watcher reload, or `SIGHUP`.
- When the connected MCP server advertises `tools.listChanged`, the host consumes upstream change notifications through the MCP client and refreshes that server's tool list without restarting the process. Refresh failures keep the previous tool list. Servers that neither emit notifications nor change config keep their current tools until restart.
- Host snapshots are immutable. `createDeviceHost` exposes the current snapshot through `info` and `describe()`, emits changes through `subscribe(listener)`, keeps first-wins collision handling in deterministic built-in-then-server-name order, and reports skipped collisions through `onToolCollision`.

## Gateway catalog updates

- `connectDevice` sends `hello` with the latest complete `DeviceInfo` on every WebSocket open and subscribes to host snapshot changes. While connected, each tool snapshot change sends `{ type: "tools", tools, revision }` with a monotonically increasing revision. Changes while offline are not queued; the next `hello` carries the latest snapshot.
- `DeviceChannel` accepts `tools` only from the active device socket with matching device identity and after `hello`, ignores revisions at or below the stored revision, and atomically replaces the stored `deviceInfo` tools while preserving `id`, `name`, and `platform`. Pending tool calls are unaffected.
- The device Durable Object records the latest revision, tool-change revision, changed timestamp, and acknowledged revision. Disconnect, replacement, and revocation clear this state along with `deviceInfo`.
- Each `/mcp` request loads device catalogs from Durable Object `describe()` data, so updated tools appear to `tools/list`, `list_devices`, `search(...)`, and tool calls on the next request. No D1 migration is needed and catalogs remain online-only.
- A changed device catalog adds one short ephemeral text block to the next `codemode` result telling the agent to call `list_devices()` for device namespace and tool count, then use `search(...)` inside `codemode` to find current tool names. If the device provides `mcp_instructions`, the notice also gives its real callable codemode path, `tools.<namespace>.mcp_instructions({})` (or bracket notation for namespaces that are not JavaScript identifiers), using the full device namespace. Notices are capped to three devices per result and acknowledged per device so they do not repeat or cross owners.
- The gateway stays stateless legacy Streamable HTTP and does not emit MCP `notifications/tools/list_changed`.

## Current limitations

- Automatic retry/backoff for unexpectedly dead servers is not implemented; recovery happens on the next config change, watcher reload, or `SIGHUP`.
- MCP servers that mutate tools at runtime without emitting `listChanged` are only refreshed by config restart or host restart.
- MCP clients that cache the `codemode` tool description are not pushed `notifications/tools/list_changed`; the ephemeral `codemode` result notice is the discovery safeguard.
