# Development

- Use pnpm for JavaScript and TypeScript commands.
- Use rg and fd for searches.
- Read `docs/VISION.md` for background. Its ideas are exploratory and do not define requirements or current scope.
- Old docs are not authoritative.
- Run `pnpm check` and `pnpm test` when tests exist.
- No comments at all.
- Never hand-write files that an official initializer, scaffold, or generator can produce. Use the generator, then edit only product logic. Look up current docs and versions before writing. Do not copy stale versions or deprecated snippets from old docs.
- Examples: `pnpm init`, `tsc --init`, `pnpm create vite`, `pnpm create cloudflare@latest`, `drizzle-kit generate`, Better Auth `auth generate`, framework generators. If a generator is interactive or blocked, stop and ask.
- Use cf for Cloudflare operations. Commit code, examples, migrations, and docs only, never credentials or runtime state.

## Boundaries

- core: wire types, DeviceConnection, errors, tool names. No registry, no fake.
- host: Pi executor and gateway connection. Must not import gateway.
- cli: thin wrapper over host. No UI.
- gateway: Worker only. Must not import host or Pi.
- Server owns device ownership. Device hello never declares owner.
- Device credentials are scoped to the device channel, not user sessions.
- No fake devices, seeds, fixtures, auth stubs, bypasses, or verification harnesses.

## Delegation

Subagents own one workstream or package. They may inspect implementation details. They must ask before changing contracts or crossing package boundaries. No fake or stub shortcuts.

Tool reference is Pi. Check `/tmp/pi` if present, else clone `earendil-works/pi` depth-1, study `packages/coding-agent/src/core/tools/`.
