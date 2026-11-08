# Headless verification (2026-11-08)

Gateway: `https://device-mcp-gateway.jounaidayoub1.workers.dev`
Deployed version: `ca6199be-1664-4ad6-a05c-60b696c52ee3`
Method: curl + Node `fetch` + `jose` (`createLocalJWKSet`/`jwtVerify`), no TTY.
Inspector: not obtained (headless curl/Node used instead, as permitted).

All requests include header `Origin: https://device-mcp-gateway.jounaidayoub1.workers.dev`
(sign-up returns `403 {"code":"MISSING_OR_NULL_ORIGIN"}` without it).

## 1. Well-known — all PASS (200)

```
curl -i $BASE/.well-known/oauth-authorization-server
curl -i $BASE/.well-known/openid-configuration
curl -i $BASE/.well-known/oauth-protected-resource
curl -i $BASE/.well-known/oauth-protected-resource/mcp
```

- `GET /.well-known/oauth-authorization-server` → 200
  `{"scopes_supported":["openid","profile","email","offline_access"],"issuer":"https://device-mcp-gateway.jounaidayoub1.workers.dev/api/auth","authorization_endpoint":".../api/auth/oauth2/authorize","token_endpoint":".../api/auth/oauth2/token","jwks_uri":".../api/auth/jwks","registration_endpoint":".../api/auth/oauth2/register",...}`
- `GET /.well-known/openid-configuration` → 200 (same metadata document)
- `GET /.well-known/oauth-protected-resource` → 200
  `{"resource":"https://device-mcp-gateway.jounaidayoub1.workers.dev/mcp","authorization_servers":["https://device-mcp-gateway.jounaidayoub1.workers.dev/api/auth"],"bearer_methods_supported":["header"],"dpop_signing_alg_values_supported":["EdDSA","ES256","ES512","PS256","RS256"]}`
- `GET /.well-known/oauth-protected-resource/mcp` → 200 (same document)

Before the fix, the first two returned 404: Better Auth serves discovery
under `/api/auth/.well-known/*`, not at the bare root. `packages/gateway/src/index.ts`
now rewrites bare-root requests to the real `/api/auth/.well-known/*` endpoints.

Unauthenticated MCP challenge (correct path, not `/mcp/.well-known/...`):

```
curl -i $BASE/mcp
→ 401
WWW-Authenticate: Bearer resource_metadata="https://device-mcp-gateway.jounaidayoub1.workers.dev/.well-known/oauth-protected-resource/mcp"
{"jsonrpc":"2.0","error":{"code":-32000,"message":"missing authorization header"},"id":null}
```

## 2. Signup — PASS

```
curl -X POST $BASE/api/auth/sign-up/email \
  -H 'content-type: application/json' -H "Origin: $BASE" \
  -d '{"name":"Headless","email":"headless-1794137189447@example.com","password":"TestPass12345!"}'
→ 200
{"token":"ythpR3dyaaPcBkybwuHwYZ2OZ8HGiZ6F","user":{"name":"Headless","email":"headless-1794137189447@example.com","emailVerified":false,"id":"WZ964qt0YyPS6ejYV7MTr8VUdJuKBq9w"}}
Set-Cookie: __Secure-better-auth.session_token=...; HttpOnly; Secure; SameSite=Lax
```

## 3. DCR — PASS

```
curl -X POST $BASE/api/auth/oauth2/register -H 'content-type: application/json' \
  -d '{"client_name":"headless-mcp-client","redirect_uris":["https://device-mcp-gateway.jounaidayoub1.workers.dev/oauth/callback"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"scope":"openid profile email offline_access","token_endpoint_auth_method":"none"}'
→ 201
{"client_id":"MJiaqwQCDuznhwcORohJZTLdYskkcNDD","client_name":"headless-mcp-client",...,"resources":["https://device-mcp-gateway.jounaidayoub1.workers.dev/mcp"]}
```

Probes: `GET /api/auth/mcp/register` → 404, `POST /api/auth/mcp/register` → 404.
That path is not an endpoint; DCR is `POST /api/auth/oauth2/register` (above).

## 4. Device authorization — PASS

```
curl -X POST $BASE/api/auth/device/code -d '{"client_id":"headless-cli","scope":"openid profile email"}'
→ 200 {"device_code":"5dYpyTcHbR1dnZgpzpkciUWVJjbILMOTle4lqdnS","user_code":"PPAA8ADA","verification_uri":"https://device-mcp-gateway.jounaidayoub1.workers.dev/device","expires_in":1800,"interval":5}

curl "$BASE/api/auth/device?user_code=PPAA8ADA" -H "Cookie: $SESSION"
→ 200 {"user_code":"PPAA8ADA","status":"pending","client_id":"headless-cli","scope":"openid profile email"}

curl -X POST $BASE/api/auth/device/approve -d '{"userCode":"PPAA8ADA"}'
→ 200 {"success":true}

curl -X POST $BASE/api/auth/device/token \
  -d '{"grant_type":"urn:ietf:params:oauth:grant-type:device_code","device_code":"...","client_id":"headless-cli"}'
→ 200 {"access_token":"K84V49Kv9U905Y1Akk9dzqcOwduEMj4o","token_type":"Bearer","expires_in":604799,"scope":"openid profile email"}
```

## 5. Register device — PASS

```
curl -X POST $BASE/devices/register -H "Authorization: Bearer $TOKEN" \
  -d '{"name":"headless-device","platform":"linux"}'
→ 201 {"id":"e4415c7b-57d7-40c0-bdb3-d5ffb0ed3f84","name":"headless-device","platform":"linux","token":"8_IfOKdmQmHDB0utCy9CV40SH5GeJxE1nfqu0TkQyaQ"}
```

## 6. OAuth authorize + consent + token exchange (PKCE) — PASS

```
# PKCE: verifier=base64url(32 random bytes), challenge=base64url(sha256(verifier))
curl "$BASE/api/auth/oauth2/authorize?client_id=MJiaqwQCDuznhwcORohJZTLdYskkcNDD&redirect_uri=$BASE/oauth/callback&response_type=code&code_challenge=HO6fZiWZ73y7g3pxCjsa6JXLJitSFejIkYDZ7yvdVOg&code_challenge_method=S256&scope=openid+profile+email+offline_access&resource=$BASE/mcp&state=headless-state" -H "Cookie: $SESSION"
→ 200 {"redirect":true,"url":"/consent?response_type=code&...&sig=..."}   (signed oauth_query)

curl -X POST $BASE/api/auth/oauth2/consent -d '{"accept":true,"oauth_query":"response_type=code&...&sig=..."}'
→ 200 {"redirect":true,"url":"https://device-mcp-gateway.jounaidayoub1.workers.dev/oauth/callback?code=7AIYZdGbVXVS3a5iwYLtXCSl2msfVOnw&state=headless-state&iss=https%3A%2F%2Fdevice-mcp-gateway.jounaidayoub1.workers.dev%2Fapi%2Fauth"}

curl -X POST $BASE/api/auth/oauth2/token -H 'content-type: application/x-www-form-urlencoded' \
  -d 'grant_type=authorization_code&code=7AIYZdGbVXVS3a5iwYLtXCSl2msfVOnw&redirect_uri=$BASE/oauth/callback&client_id=MJiaqwQCDuznhwcORohJZTLdYskkcNDD&code_verifier=$VERIFIER&resource=$BASE/mcp'
→ 200 {"access_token":"eyJ0eXAiOiJhdCtqd3Qi...","expires_in":3600,"token_type":"Bearer","scope":"openid profile email offline_access",...}
```

JWT decoded (header `typ=at+jwt`, `alg=EdDSA`):

```json
{"sub":"WZ964qt0YyPS6ejYV7MTr8VUdJuKBq9w","aud":["https://device-mcp-gateway.jounaidayoub1.workers.dev/mcp","https://device-mcp-gateway.jounaidayoub1.workers.dev/api/auth/oauth2/userinfo"],"client_id":"MJiaqwQCDuznhwcORohJZTLdYskkcNDD","azp":"MJiaqwQCDuznhwcORohJZTLdYskkcNDD","scope":"openid profile email offline_access","iss":"https://device-mcp-gateway.jounaidayoub1.workers.dev/api/auth","iat":1794137193,"exp":1794140793,"jti":"GtI75phXDB8WJd5AcwXmDkenh3F6oREs"}
```

Verified headlessly with jose against `GET /api/auth/jwks`:
`jwtVerify(token, createLocalJWKSet(jwks), { issuer: "$BASE/api/auth", audience: "$BASE/mcp", requiredClaims: ["azp","exp","sub"] })` → success, same claims.
No `cnf` claim present; gateway rejects `cnf` (DPoP) but does not require it.

## 7. MCP — PASS

```
curl -X POST $BASE/mcp -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"headless","version":"1.0"}}}'
→ 200 {"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"device-mcp-gateway","version":"0.1.0"}},"jsonrpc":"2.0","id":1}

curl -X POST $BASE/mcp ... -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
→ 202 (empty)

curl -X POST $BASE/mcp ... -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
→ 200 {"result":{"tools":[{"name":"list_devices",...}]},"jsonrpc":"2.0","id":2}

curl -X POST $BASE/mcp ... -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_devices","arguments":{}}}'
→ 200 {"result":{"content":[{"type":"text","text":"[{\"id\":\"e4415c7b-57d7-40c0-bdb3-d5ffb0ed3f84\",\"name\":\"headless-device\",\"platform\":\"linux\",\"online\":false}]"}]},"jsonrpc":"2.0","id":3}
```

## 8. Device online + tools/call — PASS

Host started headlessly:

```
DEVICE_ID=e4415c7b-57d7-40c0-bdb3-d5ffb0ed3f84 DEVICE_TOKEN=8_IfOKdmQmHDB0utCy9CV40SH5GeJxE1nfqu0TkQyaQ \
  node packages/gateway/scripts/cast-device.mjs
→ cast-device e4415c7b-57d7-40c0-bdb3-d5ffb0ed3f84 connected to https://device-mcp-gateway.jounaidayoub1.workers.dev
```

Then:

- `tools/list` → `list_devices, read, bash, edit, write` (Pi tools from the live device)
- `tools/call list_devices` → `[{"id":"e4415c7b-...","name":"headless-device","platform":"linux","online":true}]`
- `tools/call read {"device":"e4415c7b-...","path":"/etc/hostname"}` → `{"result":{"content":[{"type":"text","text":"light-ThinkPad-T490s\n"}]}}`

Device-online result: `online: true`, real file read succeeded.

## 9. Check

`pnpm --filter @device-mcp/gateway check` → pass (`tsc --noEmit`, no errors).

## Files changed (packages/gateway only, uncommitted)

- `src/index.ts` — bare-root `/.well-known/oauth-authorization-server` and
  `/.well-known/openid-configuration` handlers that rewrite to the real
  `/api/auth/.well-known/*` endpoints.
- `src/auth.ts` — `clientRegistrationDefaultResources`,
  `clientRegistrationAllowedResources` (`/mcp`), `clientRegistrationRequirePKCE`.
- `src/mcp.ts` — fixed `resource_metadata` to
  `/.well-known/oauth-protected-resource/mcp`; JWT verify now uses
  `requiredClaims: ["azp","exp","sub"]` and rejects `cnf` (DPoP) tokens.
