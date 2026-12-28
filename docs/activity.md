# Device activity and observability

Gateway activity records what the gateway observed. Host activity records what the local host observed. They are independent streams. A gateway timeout, cancellation, or disconnect does not mean the host stopped, and a gateway transport failure is not a host tool error.

## Gateway

The gateway publishes typed events at the Code Mode execution, device dispatch, device lifecycle, and OAuth state-change boundaries. The dispatch observer is shared by device calls regardless of how the caller reached it. Calls use the same ID as the device wire protocol; a Code Mode execution ID is attached only when the call belongs to a run. Independent start and end events support overlapping calls. A successful execution can have failed calls that its program handled. Gateway-local catalog searches and device listing do not create device calls. `mcp_instructions` reaches the device and is identified as discovery.

Device history includes registration, revocation, connection, disconnection, and reported catalog changes. This does not tell the gateway which local MCP server supplied a tool or caused a catalog change. The gateway observes stored, updated, or removed OAuth consent, client registration, and refresh-token revocation when Better Auth reports the corresponding operation. Anonymous registration can appear in operational counts; it has no owner history entry. OAuth metadata identifies an OAuth application ID. It does not identify or verify a model or a person using the application.

The gateway independently sends owner events to D1 and a fixed operational projection to its logger. Persistence failures do not change tool results or the outcome of the operation being observed, and a history feed can have missing events. Operator logs contain event types, outcome categories, and elapsed timing; the owner, application, device, and tool identifiers, payloads, and free-form errors are excluded. Cloudflare request invocation logging is disabled.

### Configuration

| Worker variable | Default | Effect |
| --- | --- | --- |
| `GATEWAY_ACTIVITY_HISTORY` | `true` | Write owner-scoped D1 history. `false` stops new writes; existing entries remain readable. |
| `GATEWAY_ACTIVITY_LOG_LEVEL` | `info` | `off`, `error` (failures), `info` (failures, completions, and lifecycle), or `debug` (also starts). |
| `GATEWAY_ACTIVITY_CAPTURE_CODE` | `false` | Capture Code Mode source in owner history. |
| `GATEWAY_ACTIVITY_CAPTURE_ARGUMENTS` | `false` | Capture device call arguments in owner history. |
| `GATEWAY_ACTIVITY_CAPTURE_OUTPUT` | `false` | Capture returned run and device call output in owner history. |
| `GATEWAY_ACTIVITY_CAPTURE_ERRORS` | `false` | Capture available error details in owner history. |

Capture flags apply only when history writes are enabled. A capture field is bounded to 8 KiB; over-limit content is omitted. Authentication headers, cookies, tokens, and provider credential records are never collected from the auth or connection paths. Capture filters redact credential-shaped data in user-supplied payloads on a best-effort basis; arbitrary application content can contain secrets that cannot reliably be recognized.

Apply the gateway D1 migration before enabling traffic with history writes. There is no automatic expiry; entries remain until administratively removed or the owner is deleted. If history is disabled, changing a capture flag does not change existing records.

### History consumers

`GET /activity?limit=50&cursor=...` uses the gateway's authenticated user session. It returns `{ enabled, events, nextCursor }`. `enabled` describes whether new history is being written. Request 1–100 events, default 50. Omit `cursor` on the first request; use the opaque `nextCursor` for the following page, or stop when it is `null`. Pages are newest-first by timestamp and event ID. OAuth MCP access tokens and device-channel credentials do not grant history access.

A client can key entries by their event `id`, group call events by `callId`, and attach calls to a run by `executionId` when present. The feed is best-effort and has no backfill, so handle starts or ends split across pages and unpaired events. Refresh the first page to pick up new entries. Use event kind and outcomes to describe what the gateway observed; do not infer a device's current state from persisted history.

The optional OpenTelemetry adapter in `packages/gateway/src/activity/opentelemetry.ts` accepts an OpenTelemetry `Meter` and returns an operational consumer for the gateway observer. It records counts and duration histograms with fixed event and outcome attributes. A deployment that wants instrumentation can supply a meter and exporter in its composition layer. There is no SDK or exporter dependency and the default Worker does not send telemetry to an external service.

## Local host and daemon

The host observes tool starts and completions at the shared execution boundary, transport connections and disconnects, local MCP server and catalog changes, and MCP configuration reloads. A valid reload can complete while an individual MCP server fails to start; that failure has its own event. A host call is recorded as interrupted when the local executor aborts on connection teardown. A gateway-side timeout or disconnect alone cannot produce a host outcome. Join local and gateway call facts by `callId`. Code and the parent execution ID do not travel to the host.

The daemon creates one observer for each active connection and supplies it to the host, MCP catalog, and gateway connection. It sends safe activity kinds and outcome categories to its existing bounded diagnostics buffer, available through `device-mcp logs`. The buffer runs independently of console logging and detailed history. Activity variables are read in the daemon process; restart the daemon to pick up changes to its environment.

| Local variable | Default | Effect |
| --- | --- | --- |
| `DEVICE_MCP_ACTIVITY_LOG_LEVEL` | `info` | `off`, `error`, `info`, or `debug`. |
| `DEVICE_MCP_ACTIVITY_HISTORY_PATH` | Unset | Opt in to append-only JSON Lines history at a local path. |
| `DEVICE_MCP_ACTIVITY_CAPTURE_ARGUMENTS` | `false` | Capture tool arguments in the local history file. |
| `DEVICE_MCP_ACTIVITY_CAPTURE_OUTPUT` | `false` | Capture returned tool output in the local history file. |
| `DEVICE_MCP_ACTIVITY_CAPTURE_ERRORS` | `false` | Capture tool error details in the local history file. |

The built-in file writer requires a private POSIX directory owned by the current user and refuses symlinks, non-regular, multiply linked, foreign-owned, or group/other-accessible files. It does not write on Windows, where the daemon would need a history consumer backed by an ACL-protected store. File writes are asynchronous and best-effort, with a bounded queue and no automatic expiry. Use an existing private directory; the observer does not create directories. Sensitive capture has no effect without a history consumer.
