# Deploy

Same Hono gateway app, three edges. Core Interface stays same. Adapter varies.

## Surfaces

| Edge | Base URL | Command |
|---|---|---|
| Local direct | `http://127.0.0.1:7331` | `AUTH_STUB=1 PORT=7331 node packages/gateway/dist/server.js` |
| Cloudflare Workers local | `http://127.0.0.1:8787` | `pnpm dlx wrangler dev --port 8787` in `packages/gateway` |
| Tailscale Funnel | `https://laptop.tail448eab.ts.net` | `tailscale funnel --bg --yes 7331` |

MCP URL is always `<base>/mcp`. Auth: `x-sub: stub-user` for stub runs, `Authorization: Bearer <JWT>` (Better Auth, JWKS verified) for real runs. Protocol era `modern`.

## Cloudflare Workers + D1

Adapter: `packages/gateway/src/worker.ts` — Hono + `createMcpHandler` + `createMcpServer` with `DeviceRegistry` seeded with `createFakeDevice` (`platform: workers`). No `better-sqlite3`, no Better Auth, no Pi import. `packages/gateway/src/tool-metadata.ts` holds Pi descriptions + parameters as static JSON, so the Worker bundle stays Node-free. `packages/gateway/src/tool-metadata-live.ts` does the live `createCodingTools` import for tests only.

Config: `packages/gateway/wrangler.jsonc`

```jsonc
{
  "name": "device-mcp-gateway",
  "main": "src/worker.ts",
  "compatibility_date": "2026-11-04",
  "compatibility_flags": ["nodejs_compat"],
  "vars": { "AUTH_STUB": "1" },
  "observability": { "enabled": true },
  "upload_source_maps": true,
  "d1_databases": [
    {
      "binding": "DEVICE_DB",
      "database_name": "device-mcp",
      "database_id": "633a80bf-c25d-4870-a5b5-194da91f7ae8"
    }
  ]
}
```

D1 binding is a placeholder for local `wrangler dev`. Provisioning steps:

```bash
cf auth whoami
cf cli search "create D1 database"
cf d1 create device-mcp
cf secrets put BETTER_AUTH_SECRET
pnpm dlx wrangler deploy
```

`cf deploy` is the `cf` equivalent of `wrangler deploy` for Workflows/Workers projects. Use `cf deploy` when the project is managed by the Cloudflare CLI build system, `wrangler deploy` for the `wrangler.jsonc` project.

Auth check:

```bash
cf auth whoami
pnpm dlx wrangler whoami
```

Local proof (done 2026-11-07):

```bash
pnpm dlx wrangler dev --port 8787
curl http://127.0.0.1:8787/health
# {"ok":true,"runtime":"workers"}
```

`tools/list` via Inspector CLI (modern era):

```bash
pnpm dlx @modelcontextprotocol/inspector --cli http://127.0.0.1:8787/mcp --transport http --method tools/list --header "x-sub: stub-user" --protocol-era modern --connect-timeout 30000
pnpm dlx @modelcontextprotocol/inspector --cli http://127.0.0.1:8787/mcp --transport http --method tools/call --tool-name list_devices --header "x-sub: stub-user" --protocol-era modern --connect-timeout 30000
```

`list_devices` returns `seed-device` (`platform: workers`, `online: true`). `read` with `device=seed-device&path=/tmp/nonexistent.txt` returns the fake echo.

Remote deploy blocker:

- `cf auth whoami` shows authenticated. `pnpm dlx wrangler whoami` shows not logged in (token expired, non-interactive). Run `pnpm dlx wrangler login` interactively, or set `CLOUDFLARE_API_TOKEN`, then `pnpm dlx wrangler deploy`.
- Remote deploy needs a real D1 database id (replace the placeholder), `BETTER_AUTH_SECRET`, and a `baseURL`/`TRUSTED_ORIGIN` for the deployed origin. Without those, do not fake PASS. Local `wrangler dev` proof above is the workers-runtime evidence.

## Tailscale Funnel

Local proof (done 2026-11-07, host `laptop.tail448eab.ts.net`):

```bash
AUTH_STUB=1 PORT=7331 node packages/gateway/dist/server.js
curl http://127.0.0.1:7331/health
# {"ok":true}
tailscale funnel --bg --yes 7331
curl https://laptop.tail448eab.ts.net/health
# {"ok":true}
tailscale funnel status --json
tailscale funnel --https=443 off
```

`--port 7331` exposes `127.0.0.1:7331` on HTTPS `:443` at `https://laptop.tail448eab.ts.net/`. The port `8443` handler (`127.0.0.1:8791`) stays untouched. Tested with MCP Inspector CLI (modern era):

```bash
pnpm dlx @modelcontextprotocol/inspector --cli https://laptop.tail448eab.ts.net/mcp --transport http --method tools/list --header "x-sub: stub-user" --protocol-era modern --connect-timeout 30000
pnpm dlx @modelcontextprotocol/inspector --cli http://127.0.0.1:7331/mcp --transport http --method tools/call --tool-name read --tool-arg device=seed-device --tool-arg path=/tmp/nonexistent.txt --header "x-sub: stub-user" --protocol-era modern --connect-timeout 30000
```

Same `DeviceConnection` / MCP works over the funnel URL and over direct HTTP. If funnel is not available on the host, the fallback is Cloudflare Tunnel (`cf tunnel` / `cloudflared tunnel --url http://127.0.0.1:7331`) with the same base-URL swap.

## MCP Inspector matrix

All commands use `--protocol-era modern`. Stub runs use `x-sub: stub-user`. Real runs use `Authorization: Bearer <JWT>` minted via Better Auth as in `scripts/verify.ts` (`signUpUser` + `mintAccessToken`, JWKS verify, 401 bad token, 403 wrong aud).

| URL | transport | tools/list | tools/call |
|---|---|---|---|
| `http://127.0.0.1:8787/mcp` (Workers dev) | http | PASS, Pi descriptions | `list_devices` PASS (fake) |
| `http://127.0.0.1:7331/mcp` (Node, stub) | http | PASS, Pi descriptions | `list_devices` + `read` (fake echo) PASS |
| `https://laptop.tail448eab.ts.net/mcp` (Funnel) | http | PASS, Pi descriptions | same as direct HTTP |
| Ephemeral `http://127.0.0.1:<port>/mcp` in `pnpm verify` | http | PASS | `list_devices` + `write`/`read`/`bash` with real Pi host PASS, `USE_INSPECTOR=1` PASS |

## Live remote proof — Workers gateway → real device host (2026-11-08)

Real host `laptop` served Pi tools over HTTP, exposed via Tailscale Funnel, called by the deployed Worker:

- Host: `scripts/host-http.ts`, `127.0.0.1:7399`, cwd synthetic `/tmp/opencode/device-mcp-live-*/hello.txt`, bearer token random (never logged, file `0600`, deleted after).
- Funnel: `tailscale funnel --bg --yes 7399` → `https://laptop.tail448eab.ts.net/` on `:443` **public exposure, token-gated, turned off after test** (`tailscale funnel --https=443 off`, `:8443` handler untouched). Host `/info` without token → `401`, with token → `200`.
- Worker: `DEVICES_JSON` secret (device entry `id=live-laptop, url=https://laptop.tail448eab.ts.net, ownerId=stub-user`) via `wrangler secret put`, `AUTH_STUB=1` var. Worker code gates `POST /mcp`: without `AUTH_STUB=1` → `401`; with `=1` requires `x-sub` header, else `401`. **Dev-only stub, not real auth — anyone can send any `x-sub`; `ownerId` filtering only limits which devices an arbitrary `x-sub` sees.**

Inspector CLI against `https://device-mcp-gateway.jounaidayoub1.workers.dev/mcp` (`--protocol-era modern`, `x-sub: stub-user`):

| Call | Result |
|---|---|
| `tools/list` | PASS, 5 tools |
| `list_devices` | `live-laptop, linux, online:true` |
| `write` `remote.txt` | `Successfully wrote to .../remote.txt`, verified on device disk |
| `read` `remote.txt` | `written-from-worker-e2e-...` |
| `bash` `cat remote.txt` | same content, `exit_code:0` |

Cleanup after proof: funnel `:443` off, host process stopped (`127.0.0.1:7399` down), synthetic temp dir + token + `devices.json` deleted, `DEVICES_JSON` secret deleted, worker redeployed (falls back to seed fake, `GET /health` `{"ok":true,"runtime":"workers"}`, `/debug-device` `404` after removal).

Gates: `pnpm check` PASS, `pnpm test` PASS (4 suites).

Fixes shipped:
- `packages/gateway/src/worker.ts`: `AUTH_STUB` gate, `DEVICES_JSON` registry via `HttpDeviceConnection`, cache key includes both envs.
- `packages/transport/src/http-client.ts`: bound `fetch` so Workers global `fetch` does not throw `Illegal invocation` (was masking as `DeviceOffline`).
- `packages/transport/src/http-server.ts`: token check reads `c.req.header("authorization")` (was reading `Headers` as plain record, always `401`).

Better Auth on D1 (Workers): `better-auth@1.7.18` has D1 support via `@better-auth/kysely-adapter` `D1SqliteDialect` / passing the D1 binding directly, **but** `getMigrations()` on 1.7 issues `pragma_*` queries that D1 via Worker binding rejects (`SQLITE_AUTH`, better-auth issue #10551); schema must be created manually. Not wired in this run — see Deferred below.

Worker fake devices prove the MCP shell in the Workers runtime. Real file writes happen on the device host via the same `DeviceConnection` Seam. `pnpm verify` proves the real Pi `write -> read -> bash` round-trip over direct HTTP with a real JWT.

## Deferred

- Better Auth D1 + MCP plugin on Workers (JWKS verification at edge); currently `AUTH_STUB=1` vars-gated dev token bypass only.
- Persistent device registry / pairing flow (currently static `DEVICES_JSON` secret).
- `edit` tool e2e over remote path (read/write/bash proven; edit shares same `HttpDeviceConnection` seam).
