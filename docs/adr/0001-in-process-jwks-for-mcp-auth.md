# ADR 0001: Verify MCP access tokens with in-process JWKS

Status: accepted, temporary
Date: 2026-11-08

## Context

The gateway protects `/mcp` with Better Auth's MCP OAuth. The preferred integration is the official `requireMcpAuth` wrapper from `@better-auth/mcp`.

`requireMcpAuth` verifies the bearer token against a JWKS that it fetches over HTTP from `jwksUrl` (default `<baseURL>/jwks`), using the global `fetch`.

In production on Cloudflare Workers this failed. An authenticated `POST /mcp` returned HTTP 500 and the Worker log showed `Jwks failed: Not Found`. The same flow passed locally. Unauthenticated requests, OAuth discovery, client registration, consent, and token exchange all worked.

## Cause

The Worker was fetching its own public `workers.dev` URL.

- Cloudflare does not route a same-zone `fetch()` back to a Worker; it goes to the origin, and `workers.dev` has none. Cloudflare documents error 1042 for a Worker fetching another Worker on the same zone, and the same error for a `workers.dev` URL with no Worker serving it.
- The old prototype (`device-mcp`, deployed on Workers) avoided the problem with a `localJwks` option that read keys in-process via `auth.api.getJwks()`.

The status we observed was 404, not the 1042 or 522 that Cloudflare documents, so the exact failure mode is not proven. The fix below made the production end-to-end test pass, which supports the diagnosis.

## Decision

Do not use `requireMcpAuth` for `/mcp` for now. Verify tokens in `packages/gateway/src/mcp/auth.ts` (`requireMcpAuthInProcess`, same shape as `requireMcpAuth`) with lower-level Better Auth functions:

- `verifyJwsAccessToken` from `better-auth/oauth2`, with `jwksFetch: async () => auth.api.getJwks()` and a module-level `jwksCacheKey` so keys are cached.
- `createResourceServerChallenge` from `@better-auth/oauth-provider` for 401 and 403 challenges.
- `getDpopJktFromPayload` to reject DPoP-bound tokens, which this path does not support.

Everything else stays official: `mcp()` and `jwt()` plugins, the OAuth endpoints, signing keys, and the JWKS endpoint.

## Why not the alternatives

- `requireMcpAuth` with `jwksUrl`: the failure above.
- `requireMcpAuth` with a `jwksFetch` function: not an option. `RequireMcpAuthOptions` accepts `resource`, `issuer`, `jwksUrl`, `challengeScopes`, `requiredScopes`, `isScopeSatisfied`, and `dpop`. Checked in `@better-auth/mcp` 1.7.18 (latest) and 1.8.0-beta.6. An unknown option is a type error and is ignored at runtime.
- Patching global `fetch` for the JWKS URL: hidden global behaviour.
- Hand-rolled `jose` verification reading the `jwks` table: duplicates Better Auth and was the original, less safe approach.

## Consequences

- About 60 lines of auth glue in the gateway that mirror what `requireMcpAuth` does internally: error mapping, the JSON-RPC 401 body, bearer extraction. It can drift when Better Auth changes.
- DPoP-bound tokens are rejected.
- `jose` and `@better-auth/oauth-provider` are direct gateway dependencies.

## Exit criteria

Remove the glue and return to `requireMcpAuth` when `@better-auth/mcp` accepts an in-process JWKS source, for example a `jwksFetch` option on `requireMcpAuth` or `createMcpProtectedRequestHandler`.

Then delete the helpers in `mcp.ts`, drop `jose` and `@better-auth/oauth-provider` from the gateway dependencies, and re-run the production end-to-end test.

Upstream request: not filed yet.
