# Web + CLI

Temporary label: `device-mcp`. Light metallic blue, USB-C as connection metaphor, no dark theme.

## Init commands used

- `pnpm create vite@latest packages/web --template react-ts` — create-vite 9.3.4 (first attempt, scaffolding superseded by shadcn init below)
- `pnpm dlx skills add shadcn/ui` — skills 1.7.6, installed `shadcn` + `migrate-radix-to-base` to `.agents/skills/`
- `pnpm dlx shadcn@latest init --name probe --template vite --base radix --preset nova --no-monorepo -y` — shadcn 4.23.0, style `radix-nova`, preset code `b2fA`, Tailwind v4, base radix, icon lucide. Copied that scaffold into `packages/web` (removed its `.git`, lockfiles, `node_modules`).
- `pnpm dlx shadcn@latest add card badge input dialog -y` — shadcn 4.23.0 in `packages/web`
- `pnpm add react-router better-auth qrcode` and `pnpm add -D @types/qrcode` in `packages/web`
- `pnpm init` in `packages/cli`, then `pnpm add '@device-mcp/core@workspace:*' '@device-mcp/host@workspace:*' qrcode-terminal zod` and `pnpm add -D @types/qrcode-terminal @types/node typescript`
- `pnpm exec tsc --init` in `packages/cli`, then adapted `tsconfig.json` to the monorepo `tsconfig.base.json` pattern used by core/gateway/host

No hand-written `index.html`, `vite.config.ts`, `components.json`, or shadcn skeleton: all come from the CLIs above. Product logic (pages, gateway client, fixtures, theme tokens, CLI pairing/transport) sits on top.

## Docs consulted

- Context7 Tailwind CSS `/tailwindlabs/tailwindcss.com` — Tailwind v4 with `@tailwindcss/vite`, `@import "tailwindcss"`
- Context7 shadcn/ui `/shadcn-ui/ui` — Vite init, `shadcn init` / `add`, `components.json`
- Context7 Better Auth `/better-auth/better-auth` — `createAuthClient` from `better-auth/react`, `useSession`, `signIn`
- Context7 React Router `/remix-run/react-router` — `createBrowserRouter` + `RouterProvider`
- `agent-browser skills get core` — snapshot/ref workflow, `wait --load`, `--no-sandbox` in containers

## Run dev

```sh
pnpm install
VITE_OFFLINE=1 pnpm --filter @device-mcp/web dev
# open http://127.0.0.1:5173
```

Routes: `/` dashboard (devices, Add device modal with QR + copy-paste), `/sign-in`, `/consent`, `/settings`, `/pair`.

Gateway URL: `VITE_GATEWAY_URL` (default `http://127.0.0.1:7331`), pairing base `VITE_PAIRING_URL`. Offline fixtures in `packages/web/dev/fixtures.ts` are used when `VITE_OFFLINE=1` or the gateway is unreachable.

## Pairing e2e

```sh
pnpm build
node packages/cli/bin.mjs --help
node packages/cli/bin.mjs pair --token setup_synthetic_test --mode http --port 7332
# in another terminal:
curl http://127.0.0.1:7332/health
curl http://127.0.0.1:7332/describe
node packages/cli/bin.mjs status
node packages/cli/bin.mjs unpair
```

`pair` prints a terminal QR encoding the pairing URL (`/pair?token=…`), POSTs `/pair` to the gateway when reachable (otherwise stores the setup token for offline dev), saves a 0600 credential, then runs the DeviceHost. Default transport is outbound WebSocket (`ws`); `--mode http --port 7332` serves HTTP for Tailscale/frp/tunnel.

Credential: Linux `~/.config/device-mcp/credentials.json`, macOS `~/Library/Application Support/device-mcp/`, Windows `%APPDATA%\device-mcp\`.

## Checks

```sh
pnpm check
pnpm build
pnpm test
```
