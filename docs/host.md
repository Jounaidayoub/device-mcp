# Host MCP catalog and live updates

Status: current implementation.

## MCP catalog

`startMcpCatalog` in `packages/host/src/mcp.ts` keeps local MCP servers as a live catalog instead of a startup snapshot.

- The device daemon reads `mcp.json` and owns the local catalog and gateway connection. The catalog watches the config path with debounced content-snapshot polling; on Linux and macOS the daemon also reloads on `SIGHUP`.
- A reload reads and validates the whole config. A malformed config reports an error and keeps the current catalog untouched.
- Servers are diffed by name and config. Unchanged servers stay running, added servers start, changed servers start a replacement and swap only after connect and `tools/list` succeed, and removed or disabled servers close. Failed replacements keep the old server; failed new servers are skipped and reported.
- When an upstream server advertises `tools.listChanged`, the MCP client refreshes that server's tool list in place and the catalog publishes the update without restarting the process. Refresh errors keep the previous tools.
- Transient protocol errors (for example a late response to an aborted call) are reported without killing the server; only transport/process close removes its tools from the catalog snapshot immediately and reports the error. The server is retried on the next reload (including `SIGHUP`) even if the config is unchanged.
- A failed connection/handshake closes the transport and kills any stubborn child process before reporting the failure.
- Before closing a replaced or removed server, the catalog waits for its in-flight calls to drain up to the bounded drain timeout.
- The public catalog exposes the current executors, change subscription, explicit reload, and close. Config watching, diffing, and server lifecycle stay internal.

## Device snapshot and connection

- `createDeviceHost` derives `DeviceInfo` from built-in tools, the current MCP executors, and the host-provided `mcp_instructions` proxy tool. On catalog changes it rebuilds the snapshot, updates `mcp_instructions` server metadata/instructions, and notifies `subscribe` listeners when tool definitions change.
- `connectDevice` sends `hello` with the full `DeviceInfo` on connect/reconnect, and sends `hostChanged` with the full snapshot when the host snapshot changes while connected. Changes while offline are not queued; the next `hello` carries the latest snapshot.

## Gateway catalog updates and agent hint

- `DeviceChannel` accepts `hostChanged` only from the active socket after `hello`, verifies device identity, stores the full updated `DeviceInfo` and a pending notice token together, and rejects invalid wire payloads with a UTF-8-safe close reason (max 123 bytes). New connections, `hello`, disconnect, and revoke clear the notice.
- Every `/mcp` request loads the device snapshot and pending notice in one Durable Object RPC/storage read, so `list_devices`, `search`, `codemode`, and tool calls see updated tools on the next request. No D1 migration is needed.
- The next `codemode` result appends a short informational hint for up to three changed devices (sorted and sanitized/truncated names) plus an overflow summary. The hint notes that the catalog changed, how many tools the device now has, and the available discovery paths (`await tools.list_devices()`, `search({ namespace })`, and conditionally `tools.<namespace>.mcp_instructions({})` when that device exposes the tool). It clears only the shown notice token so a newer catalog change is not swallowed.
- `GATEWAY_CATALOG_NOTICES` controls the hint (default `true`).

## Current limitations

- The gateway does not send MCP `notifications/tools/list_changed` to connected MCP clients; the next `codemode` result hint is the discovery signal.
- `mcp_instructions` reads instructions captured from each upstream server's MCP `initialize`; it updates when that server is restarted or replaced, not on `tools.listChanged`.
- Dead MCP server processes are not automatically retried in the background; recovery happens on the next config reload or `SIGHUP`.
