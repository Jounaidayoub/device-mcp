# Verification

Two ephemeral checks. Both tear down after themselves. Both use synthetic
accounts only and never print credentials or tokens.

## Iron Law

No completion claim without fresh verification evidence. The loop is
IDENTIFY -> RUN -> READ -> VERIFY -> ONLY THEN CLAIM. Pass/fail is
decided by script exit code, never by narrative. If a check was not run
fresh in this session, its status is UNPROVEN, not PASS.

## Verify skill (gather -> act -> verify -> fix)

Any agent can close the loop without asking the author:

1. IDENTIFY: run `git status --short` and `git diff --stat <base>`.
2. RUN:run the one-command gate below. Every gate prints a
   `RECEIPT cmd="..." exit=<code> sha=<sha256>` line.
3. READ: read the exit code of the last gate. Do not summarize from
   memory.
4. VERIFY: count FAILs. Zero FAILs means PASS. UNPROVEN items are
   listed, never folded into PASS.
5. FIX: if a gate fails, fix, then re-run the whole gate fresh.
   Do not claim after a partial re-run.

## One-command runbook

```bash
pnpm verify:full
```

`verify:full` chains `pnpm build && pnpm check && pnpm test &&
pnpm verify && pnpm verify:browser` with exit-code gating. The first
failing gate stops the chain and propagates its exit code. This is
the deterministic gate: command + exit + receipt SHA.

For diff-scoped behavior proof, pass a base ref:

```bash
pnpm verify -- --since HEAD~1
```

`--since` runs `git diff --stat <ref>`, prints a receipt, and notes
whether test files were touched. It never weakens the result.

Individual gates (same as `verify:full` steps):

```bash
pnpm build
pnpm check
pnpm test
pnpm verify
pnpm verify:browser
```

`pnpm verify` runs `node scripts/verify.ts`.
`pnpm verify:browser` runs `bash scripts/browser-verify.sh`.

Before browser checks, the browser guide is `agent-browser skills get core`.

## Receipts

Every check emits `RECEIPT cmd="..." exit=0 sha=<16 hex>`. `sha` is
the first 16 chars of sha256 over the check output. A missing or
stale receipt means UNPROVEN. Tamper and cross-check gates also emit
receipts. Receipts are the evidence artifact; paste them with any
completion claim.

## Tamper check

`verify.ts` scans `packages/core/src/core.test.ts` (16 `it`),
`packages/gateway/src/gateway.test.ts` (8), and
`packages/host/src/host.test.ts` (8). A check fails if the `it`
count drops below baseline or if `it.skip` / `describe.skip` /
`.only(` / `xit(` appears. Green cannot be faked by gutting tests.

## UNPROVEN semantics

SKIP and UNPROVEN are not PASS. Current UNPROVEN items:

- Real JWT OAuth (only the `x-sub` stub is exercised)
- MCP Inspector CLI (run `USE_INSPECTOR=1 pnpm verify` to prove)
- WS transport (`GET /ws` is a 501 stub)
- Dashboard UI (no web surface yet; browser driver SKIPs)

## scripts/verify.ts

Ephemeral env: real HTTP gateway on `http://127.0.0.1:<ephemeral>`
(port 0), real Pi host rooted at a fresh `mkdtemp` tmp dir
(`/tmp/device-mcp-verify-*`), plus the seeded in-memory fake device.
Auth is the `x-sub` stub header (no real OAuth). Tmp dir is deleted
on exit. No fixed ports.

Checks, in order:

1. Tamper scan — `it` counts at baseline, no skip/only
2. SPEC/PRODUCT cross-check — vocabulary and flows present
3. `--since` diff (only when flag given) — `git diff --stat` receipt
4. `GET /health` — expects `{ ok: true }`
5. MCP `tools/list` — expects `list_devices`, `read`, `bash`, `edit`, `write`
6. Cross-check live tools = SPEC/PRODUCT — same five tools
7. `tools/call list_devices` — expects both `seed-device` and
   `verify-device`
8. `tools/call write` — writes `hello-verify` to the tmp dir
9. `tools/call read` — reads back `hello-verify`
10. `tools/call bash` — runs `echo hello-bash`, expects the output back

`tools/list` is a curl JSON-RPC equivalent

Expected output: `[PASS]` per check, each with a `RECEIPT` line,
then `verify: N passed, 0 failed, M receipts`, then four `UNPROVEN`
lines, then cleanup line. Exit code is `0` only if every check
passes. If `packages/*/dist` is missing it prints `run pnpm build`
and exits `1`.

## scripts/browser-verify.sh

Ephemeral ports picked via `node net.createServer()` for both
gateway and web. Boots the gateway with
`PORT=<ephemeral> node packages/gateway/dist/server.js`, waits for
`/health`, then drives `agent-browser`:

`open http://127.0.0.1:<gateway>/health`, snapshot, read
`document.body.innerText`, `close`. Containers and sandboxed Linux
need `open --args "--no-sandbox"`; the script already does this and
closes any stale browser daemon first. Synthetic account
`verify@example.test`, password never printed or stored.

Dashboard flow (`/sign-in` -> devices -> add-device token, QR/code
presence via snapshot + selector counts) is implemented as a
detect-and-branch: it looks for a web surface in `apps/web`,
`apps/dashboard`, `web`, `dashboard`, `packages/web`. Worktree has
no web surface yet, so those steps report `[SKIP]` / `UNPROVEN`
with the reason rather than faking a pass. When a dashboard lands,
the script boots it on the ephemeral web port and navigates
`/sign-in`; device listing and QR/code presence checks follow the
same snapshot pattern
(`snapshot -i`, `fill`/`click`, `get count "canvas, img[alt*=QR]"`).

Expected output now: `[PASS] gateway GET /health` plus `RECEIPT`,
`[PASS] agent-browser open`, `[PASS] gateway /health via browser`
plus `RECEIPT`, `[SKIP] dashboard /sign-in -> devices -> add-device
token`, `[SKIP] dashboard QR/code element presence`, two `UNPROVEN`
lines, teardown line, exit `0`. If the gateway fails to come up the
script dumps the gateway log tail and exits non-zero; it never
prints synthetic credentials or pairing tokens (only presence and
counts).

## Transport truths

One DeviceConnection Adapter family, one RPC. The host always
listens on `127.0.0.1:7331`. What varies is only the gateway base
URL the host or MCP client uses. Same code, same token flow.

1. **Local direct** — host listens `127.0.0.1:7331`, gateway base
   URL is `http://127.0.0.1:7331`. No tunnel. Loopback-only dev
   and single-machine runs.
2. **Tailscale Funnel** — `tailscale funnel --port 7331` exposes
   the host as `https://<host>.<tailnet>.ts.net`; that URL is the
   gateway base URL. Same MCP/WS code, HTTPS edge from Funnel.
3. **Cloudflare Tunnel** — `cloudflared tunnel --url
   http://127.0.0.1:7331` exposes the host as
   `https://<tunnel>.trycloudflare.com`; that URL is the gateway
   base URL. Same code, quick-tunnel edge from `cloudflared`.

In all three cases the only thing being published is a reachable
URL plus the device token. Later, plain WS relay is replaced by
WS Durable Objects behind the same DeviceConnection Seam, same
`hello` / `call` / `result` / `cancel` protocol, same
`ToolCallInput` / `ToolCallResult` shapes.
