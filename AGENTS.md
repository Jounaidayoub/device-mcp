# Development

- Use pnpm for JavaScript and TypeScript commands.
- Use rg and fd for searches.
- Run pnpm check and pnpm test after code changes.
- Use the MCP Inspector CLI for protocol verification and agent-browser for browser checks.
- Before browser checks, read `agent-browser skills get core`; use synthetic accounts for tests and never print credentials or tokens.
- If testing requires the user's actual browser, use Chrome DevTools MCP.
- Delegate bounded mechanical work to cheaper agents, while guiding and orchestrating their work.
- Use cf for Cloudflare operations. Commit code, .env examples, migrations, and docs only — never credentials or runtime state.
- No comments at all.

## Context pointers

- **Read `docs/SPEC.md` when changing core Interfaces** — DeviceConnection Seam, DeviceHost, Tool, ToolCallInput/Result, flows, auth. Single source for core.
- **Read `docs/PRODUCT.md` when changing product, audience, surfaces, or gateway deployment** — PRD, generic temporary name, platform agnostic. Single source for product.
- **Tool reference is Pi.** Check `/tmp/pi` if present, else clone `earendil-works/pi` depth-1, study `packages/coding-agent/src/core/tools/` for read/bash/edit/write + ToolCall shapes.

## Project stance

- **Prototype disposable.** Favor clarity over compatibility. Rip and replace freely.
- **Temporary name.** `device-mcp` is a working label only. Keep branding, domains, and docs generic.
- **Build in the open, open source.** Persist decisions in `docs/` so future runs share the same context.
- **Broad, seamless, multi-surface.** Same core behind GUI tray (Win/Mac/Linux), CLI/headless, web dashboard. Simplicity for non-developers, speed for developers.
- **Platform agnostic.** Gateway or transport varies by adapter (Cloudflare / self-host / VPS / Tailscale / frp / Tunnel). Core Interfaces stay same.
- **Core first.** Design deep Modules: small Interface, behaviour hidden inside. Speak Module / Interface / Seam / Adapter / Depth / Leverage / Locality consistently. Introduce a Seam only where behaviour actually varies.
- **Tools are Pi built-ins.** `list_devices` + `read / bash / edit / write` only. Adapters are implementation variants behind the same Interface, not a Plugin API. Tool behaviour comes from Pi, core owns wire types only.
- **Auth delegated to Better Auth.** Gateway trusts verified JWT `sub`/`azp` from `@better-auth/mcp`. Default is all owner devices; default root is user home. Tools run as the OS user. Keep model behavior and orchestration outside this project.
- **Errors are explicit types.** Define Error union in core, never throw strings. Map errors at boundaries, handle them there. No implicit failures.
