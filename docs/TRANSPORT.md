# Transport Adapters

Both transports sit behind the core `DeviceConnection` seam (`describe()` + `call(ToolCallInput)`), same RPC (`hello` / `call` / `result` / `cancel`) as in `docs/SPEC.md`. No transport-specific code leaks into gateway MCP logic: adapters map shell failures to core errors (`device_offline`, `tool_execution`, `auth_failed`, `invalid_wire`).

## Gateway side

- `HttpDeviceConnection({ url, token, deviceId })` — `GET /info` for `describe()`, `POST /tools/<name>` for `call()`, `POST /cancel` for `cancel()`. Fetch failure / timeout / non-2xx maps to `DeviceOfflineError`; 401/403 to `AuthFailedError`; 400 to `InvalidWireError`; unparseable 2xx body to `InvalidWireError`.
- `WsDeviceConnection({ url, token, deviceId })` — gateway dials a device WS server, stores the device's `hello` for `describe()`, sends `{type:"call"}` and awaits `{type:"result"}` by id. Close / timeout maps to `DeviceOfflineError`; `cancel(id)` sends `{type:"cancel"}` and rejects the pending call.
- `startWsGatewayServer()` + `connectionFor(deviceId)` — gateway-side server accepting outbound device `WsClient` connections. `connectionFor` returns a `DeviceConnection` backed by the live session for that device id; no session maps to `DeviceOfflineError`.

## Device side

- `startDeviceHttpServer(host, { host, port, token })` — Hono server, default `127.0.0.1`. `PORT` / `HOST` env via `httpServerOptionsFromEnv()`, default port `7331`. Routes: `GET /health`, `GET /info`, `POST /tools/:name`, `POST /cancel`. Tool execution failures are returned as `ToolCallResult` with `isError: true` (SPEC `tool_execution` mapping), not HTTP 5xx.
- `startDeviceWsServer(host, { host, port, token })` — device-side WS server for gateway-dialed topology; sends `hello` on connect, dispatches `call` to `host.execute`, `cancel` aborts the in-flight call.
- `WsClient(host, { url, token, reconnectBaseMs, reconnectMaxMs })` — device outbound WebSocket: sends `hello` on connect, dispatches `call` to `host.execute`, sends `result` back, supports `cancel`, reconnects with exponential backoff until `close()`.

Token, when configured, is `Authorization: Bearer <token>` (HTTP header, WS header or `?token=` query for WS). Mismatch → 401.

## Gateway URL is a plain URL

There is no separate code path for tunnels. The gateway only ever sees a plain `url` string:

- Local: `http://127.0.0.1:7331` or `ws://127.0.0.1:<port>`
- Tailscale Funnel: `https://<host>.tailnet.ts.net` (or the funnel `wss://` equivalent) — just set `url` to that HTTPS URL and `token` to the device token.
- Cloudflare Tunnel: `https://<name>.trycloudflare.com` (or `wss://`) — same: set `url` + `token`.

Same `HttpDeviceConnection` / `WsDeviceConnection` / `WsClient` code works in all cases; only config changes. Point the tunnel at the device's local `127.0.0.1:7331` (HTTP) or WS port. No Cloudflare account is required for local development — loopback tests cover the same code paths.

## Manual test

```sh
node --input-type=module -e "
import { createDeviceHost } from './packages/host/dist/index.js';
import { startDeviceHttpServer } from './packages/transport/dist/index.js';
const host = createDeviceHost({ id: 'manual-1', ownerId: 'owner-1' });
console.log((await startDeviceHttpServer(host, { port: 7331 })).url);
"
curl http://127.0.0.1:7331/info
curl -X POST http://127.0.0.1:7331/tools/bash -H 'content-type: application/json' \
  -d '{"id":"123e4567-e89b-12d3-a456-426614174000","name":"bash","arguments":{"command":"echo manual-ok"}}'
```

## Tests

`packages/transport/src/transport.test.ts`: InMemory fixture, HTTP loopback (spawn server + host, bash/read round-trip), WS loopback (gateway dials device server), WS outbound loopback (`WsClient` + gateway server), offline → `DeviceOfflineError` mapping, and `cancel` aborting an in-flight call. Ports are OS-assigned (`port: 0`), no fixed-port flakiness.
