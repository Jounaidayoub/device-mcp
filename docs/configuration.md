# Configuration

The hosted gateway uses `https://devicemcp.jounaid.dev`. Its custom domain is attached directly to the Cloudflare Worker. Keep production routes out of the shared Wrangler config so local development and tests retain their own host and port. Leave `PUBLIC_GATEWAY_URL` unset on the hosted Worker so existing `workers.dev` clients and new clients each receive OAuth metadata for their own origin.

Status: current implementation.

## Precedence and validation

Precedence is package default < environment variable < explicit per-call or method option. There are no per-request query overrides for limits.

Gateway environment values are trimmed and validated when configuration is read. Blank or whitespace-only values use the default; invalid values fail with a configuration error (`GatewayConfigError`). Positive-integer variables accept only safe positive integers, and booleans accept `true`, `false`, `1`, or `0` case-insensitively.

The tuning variables below have package defaults and matching defaults in `wrangler.jsonc` `vars`; setting them in the Worker environment is optional and only overrides a default. `packages/gateway/.dev.vars.example` contains only the required `BETTER_AUTH_SECRET=` placeholder with no value or generated secret.

## Gateway Worker auth

| Variable | Required | Default | Behavior |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | Yes | None | Better Auth signing secret with no default or runtime generation. Supply it locally in `.dev.vars` and in deployment with a Wrangler secret (for example `wrangler secret put BETTER_AUTH_SECRET`); never commit a real value. |
| `PUBLIC_GATEWAY_URL` | No | Incoming request origin | Public base URL for Better Auth and OAuth/MCP metadata. Unset, blank, or whitespace-only values use the request origin; a configured value is trimmed and a trailing slash is stripped. Explicit URLs are preserved. Set it when the public URL differs from the request origin. |

## Gateway Worker Code Mode overrides

These values are positive integers; invalid values fail with `GatewayConfigError`.

| Variable | Default | Unit | Behavior |
| --- | --- | --- | --- |
| `CODEMODE_TIMEOUT_MS` | `120000` | ms | Wall-clock script timeout passed to `buildTools` as `CodeModeOptions.timeoutMs`. |
| `CODEMODE_MAX_TOOL_CALLS` | `25` | calls per script | Maximum tool invocations passed as `CodeModeOptions.maxToolCalls`. |
| `CODEMODE_MAX_OUTPUT_BYTES` | `65536` | bytes | Maximum retained output and log bytes passed as `CodeModeOptions.maxOutputBytes`. |
| `CODEMODE_TOKEN_BUDGET` | `2000` | tokens | Inline `codemode` tool description budget passed as `CodeModeOptions.tokenBudget`. |

## Gateway Worker tuning

| Variable | Default | Unit | Behavior |
| --- | --- | --- | --- |
| `GATEWAY_DEVICE_CALL_TIMEOUT_MS` | `120000` | ms | Per-call device timeout passed from `loadUserDevices` to `DeviceChannel.callTool` and used as the Durable Object fallback. The effective value is `max(configured, CODEMODE_TIMEOUT_MS)`; an explicit `callTool(input, timeoutMs)` argument still overrides it. |
| `GATEWAY_SOCKET_STALE_THRESHOLD_MS` | `75000` | ms | Active-socket staleness threshold used for online state checks and call routing. Must be greater than the host heartbeat sum (`DEVICE_MCP_PING_INTERVAL_MS + DEVICE_MCP_PONG_TIMEOUT_MS`; defaults `30000 + 10000 = 40000 < 75000`). The CLI also reads this variable from the host environment for startup validation. |
| `GATEWAY_ONLINE_PROBE_TIMEOUT_MS` | `1500` | ms | Timeout for each device Durable Object online probe used by `GET /devices`. |
| `GATEWAY_CATALOG_NOTICES` | `true` | boolean | Controls the ephemeral changed-catalog hint appended to the next `codemode` result; disabling it does not disable catalog updates. See [host.md](host.md) for catalog update mechanics. |

## Host and CLI

Read by `device-mcp run` from `packages/cli/src/config.ts`.

| Variable | Default | Unit / format | Behavior and constraints |
| --- | --- | --- | --- |
| `GATEWAY_URL` | `https://devicemcp.jounaid.dev` | URL | Gateway base URL. Precedence is `--gateway-url`, `GATEWAY_URL`, the saved gateway, then the default. Values are trimmed and trailing slashes stripped; blank or whitespace-only values are ignored. |
| `DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES` | `65536` | bytes | Positive integer passed to `createDeviceHost` as `maxInlineOutputBytes`. Larger text output is truncated to a preview and spilled. |
| `DEVICE_MCP_SPILL_DIR` | `<os tmpdir>/device-mcp-output` | path | Optional directory for full spilled output; blank or whitespace-only values are ignored. Must be a non-empty path when set. |
| `DEVICE_MCP_CWD` | Process cwd | path | Working directory for Pi tools; trimmed, with blank or whitespace-only values falling back to the process cwd. |
| `DEVICE_MCP_PING_INTERVAL_MS` | `30000` | ms | Positive integer heartbeat ping interval passed to `connectDevice`. |
| `DEVICE_MCP_PONG_TIMEOUT_MS` | `10000` | ms | Positive integer heartbeat pong timeout passed to `connectDevice`. |
| `DEVICE_MCP_CONFIG_DIR` | `<OS app config>/device-mcp` | path | Overrides the app config directory; `credential.json` and `mcp.json` are resolved under it. Defaults are `$XDG_CONFIG_HOME/device-mcp` or `~/.config/device-mcp` on Linux, `~/Library/Application Support/device-mcp` on macOS, and `%APPDATA%/device-mcp` or `~/AppData/Roaming/device-mcp` on Windows. |

Heartbeat constraint: `DEVICE_MCP_PING_INTERVAL_MS + DEVICE_MCP_PONG_TIMEOUT_MS` must be strictly less than the gateway stale threshold. The CLI validates against `GATEWAY_SOCKET_STALE_THRESHOLD_MS` from the host environment when present, otherwise `75000` ms, and fails startup when the sum is greater than or equal to the threshold.

See [codemode.md](codemode.md) for Code Mode behavior and [host.md](host.md) for host MCP catalog updates.
