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
  "d1_databases": [
    {
      "binding": "DEVICE_DB",
      "database_name": "device-mcp",
      "database_id": "00000000-0000-0000-0000-000000000000"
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

Worker fake devices prove the MCP shell in the Workers runtime. Real file writes happen on the device host via the same `DeviceConnection` Seam. `pnpm verify` proves the real Pi `write -> read -> bash` round-trip over direct HTTP with a real JWT.
