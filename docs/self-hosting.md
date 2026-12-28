# Self-hosting the gateway

Reference for running the current gateway locally and deploying it to a different Cloudflare account with the existing Wrangler setup. These steps do not provision access controls or change Cloudflare account permissions.

Use a separate private checkout for self-host files. Do not edit committed `packages/gateway/wrangler.jsonc`, commit local config/secrets, or run the production `deploy`/`db:*:remote` scripts or CI workflows for a self-host deployment.

## Local development

Run from the repository root:

1. Install dependencies and build the CLI:

```sh
pnpm install
pnpm build
```

2. Keep `BETTER_AUTH_SECRET` (at least 32 characters) in the ignored `packages/gateway/.dev.vars` file. Do not commit or print it. Leave `PUBLIC_GATEWAY_URL` unset locally; the gateway uses the request origin (`http://localhost:8787`). Do not set an empty `PUBLIC_GATEWAY_URL=`.

3. Apply migrations to the isolated local D1 database and start the Worker:

```sh
pnpm --filter @device-mcp/gateway db:apply:local
pnpm --filter @device-mcp/gateway dev
```

`dev` runs locally by default, with local D1/Durable Object state under ignored `.wrangler/` directories. Check health and connect the CLI with an explicit gateway URL and isolated config directory:

```sh
curl http://localhost:8787/health
DEVICE_MCP_CONFIG_DIR="$HOME/.config/device-mcp-selfhost-local" \
  node packages/cli/dist/index.js run --gateway-url http://localhost:8787 --name local-device
```

Complete sign-up/sign-in and device approval in the browser using the printed URL and code.

## Different Cloudflare account

Use a separate private checkout. The committed `wrangler.jsonc` contains the author's Worker and D1 resources.

### Authenticate and create D1

Use the same Cloudflare account for `cf` and Wrangler:

```sh
cf auth login
cf auth whoami
pnpm --filter @device-mcp/gateway exec wrangler login
pnpm --filter @device-mcp/gateway exec wrangler whoami
cf d1 create --name <your-d1-database-name>
cf d1 list --name <your-d1-database-name>
```

Record the returned database ID. For API tokens or multiple accounts, set `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` outside the repository.

### Generate the self-host config

From the repository root, generate ignored `packages/gateway/wrangler.selfhost.jsonc` from the committed `packages/gateway/wrangler.jsonc`:

```sh
pnpm --filter @device-mcp/gateway selfhost:config \
  --name <your-worker-name> \
  --d1-name <your-d1-database-name> \
  --d1-id <DATABASE_ID> \
  --public-url https://<your-public-gateway-host>
```

All four options are required. `--public-url` must be the exact HTTPS origin clients use, without path, query, trailing slash, or credentials; for workers.dev, use `https://<worker-name>.<your-account-subdomain>.workers.dev`.

The helper reads the existing JSON config without modifying it, replaces the Worker name and D1 name/ID, sets `vars.PUBLIC_GATEWAY_URL`, and drops inherited `env`, routes, account IDs, and D1 preview IDs. It preserves the rest of the base config (assets, Durable Object binding/migration, `secrets.required`, timeout vars) and contains no secrets. It rejects missing/invalid options and a `--d1-id` matching the base config's `database_id` case-insensitively. The generated file is ignored and must never be committed. Pass `-c wrangler.selfhost.jsonc` to every Wrangler command for this deployment.

### Remote migrations

From the repository root, apply the repository migrations to the new remote database (pass the database ID explicitly):

```sh
cf d1 migrations apply <DATABASE_ID> --dir packages/gateway/drizzle
```

### First deployment and secrets

The config requires `BETTER_AUTH_SECRET` (at least 32 characters), and Wrangler cannot set a secret on a Worker that does not exist yet. On first deployment, create a protected temporary secret file outside the checkout in dotenv format (`BETTER_AUTH_SECRET=...`) and pass it with `--secrets-file`:

```sh
umask 077
secret_file="$(mktemp "${TMPDIR:-/tmp}/device-mcp-selfhost.XXXXXX")"
node -e 'process.stdout.write(`BETTER_AUTH_SECRET=${require("node:crypto").randomBytes(32).toString("base64")}\n`)' > "$secret_file"
pnpm --filter @device-mcp/gateway exec wrangler deploy -c wrangler.selfhost.jsonc --minify --secrets-file "$secret_file"
rm -f "$secret_file"
```

This uses the project's pinned Wrangler/config compiler. Delete the temporary file after the command. Do not reuse the local development secret or commit secrets. Check health:

```sh
curl https://<your-public-gateway-host>/health
```

Subsequent deployments preserve existing secrets. To rotate `BETTER_AUTH_SECRET`, use the interactive prompt (creates and deploys a new version immediately):

```sh
pnpm --filter @device-mcp/gateway exec wrangler secret put BETTER_AUTH_SECRET -c wrangler.selfhost.jsonc
```

### Updates

1. Update the code, then regenerate `packages/gateway/wrangler.selfhost.jsonc` with the same `selfhost:config` command and your own values.
2. Apply new remote D1 migrations before deploying the new Worker code:

```sh
cf d1 migrations apply <DATABASE_ID> --dir packages/gateway/drizzle
pnpm --filter @device-mcp/gateway exec wrangler deploy -c wrangler.selfhost.jsonc --minify
```

Durable Object migrations in the copied config are applied by the Wrangler deployment. Existing secrets remain in place.

## CLI and MCP endpoint

Always pass `--gateway-url` (or set `GATEWAY_URL`) for a non-default gateway; the default is the project's production URL. Keep credentials and `mcp.json` isolated per gateway:

```sh
DEVICE_MCP_CONFIG_DIR="$HOME/.config/device-mcp-selfhost" \
  node packages/cli/dist/index.js run \
  --gateway-url https://<your-public-gateway-host> \
  --name <device-name>
```

Use the same `DEVICE_MCP_CONFIG_DIR` with `status` and `revoke`; otherwise they read the CLI's default config directory:

```sh
DEVICE_MCP_CONFIG_DIR="$HOME/.config/device-mcp-selfhost" node packages/cli/dist/index.js status
DEVICE_MCP_CONFIG_DIR="$HOME/.config/device-mcp-selfhost" node packages/cli/dist/index.js revoke
```

The MCP endpoint is `https://<your-public-gateway-host>/mcp` (local: `http://localhost:8787/mcp`). It requires a Bearer OAuth access token. OAuth discovery is at `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`, with browser sign-in/consent at `/sign-in` and `/consent`. `PUBLIC_GATEWAY_URL` must match the public origin used by CLI and MCP clients because it sets OAuth issuer/resource URLs. If it changes, update the config, redeploy, and point clients at the new URL.

## Current auth and trust notes

- The current gateway has built-in email/password sign-up/sign-in, device-code approval, and OAuth dynamic client registration.
- The repository adds no account allowlist, external IdP, Turnstile, Cloudflare Access, or other edge access policy. Anyone who can reach the deployment can use public auth pages and attempt sign-up/client registration; current gateway code scopes devices and `/mcp` access to the authenticated user's owned devices.
- A deployed workers.dev URL or custom domain is public unless you add access controls at your Cloudflare account/edge. These steps add no permissions, policies, routes, or account settings.
- `/health` is unauthenticated. Keep `BETTER_AUTH_SECRET` private; changing it can affect existing sign-in sessions and access tokens, so treat rotation as an auth-impacting change and re-check clients afterward. Keep `.dev.vars`, generated config, and temporary secret files out of version control.
