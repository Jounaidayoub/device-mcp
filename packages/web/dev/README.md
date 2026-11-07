# Offline dev

Synthetic fixtures live in `fixtures.ts`. The dashboard falls back to them when `VITE_OFFLINE=1` or when the gateway at `VITE_GATEWAY_URL` is unreachable, so the UI boots without a server.

Run:

```sh
pnpm --filter @device-mcp/web install
VITE_OFFLINE=1 pnpm --filter @device-mcp/web dev
```

Open http://127.0.0.1:5173 — devices list, Add device modal (QR + copy-paste command), /sign-in, /consent and /settings render from fixtures.
