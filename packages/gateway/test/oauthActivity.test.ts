import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { z } from "zod";
import { toolCallResultSchema } from "@device-mcp/core";
import { createUser } from "./helpers.js";

const base = "http://localhost:8787";

it("records OAuth authorization lifecycle without exposing credentials in owner history", async () => {
  const user = await createUser("oauth-activity");
  const headers = {
    Origin: base,
    Authorization: `Bearer ${user.sessionToken}`,
    "Content-Type": "application/json",
  };
  const callback = `${base}/oauth-callback`;
  const registration = await SELF.fetch(`${base}/api/auth/oauth2/register`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      application_type: "native",
      redirect_uris: [callback],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "openid offline_access",
    }),
  });
  expect(registration.status).toBe(201);
  const { client_id: appId } = z.object({ client_id: z.string().min(1) })
    .parse(await registration.json());
  const base64url = { alphabet: "base64url", omitPadding: true } as const;
  const verifier = crypto.getRandomValues(new Uint8Array(32)).toBase64(base64url);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    client_id: appId,
    response_type: "code",
    redirect_uri: callback,
    code_challenge: new Uint8Array(hash).toBase64(base64url),
    code_challenge_method: "S256",
    scope: "openid offline_access",
    resource: `${base}/mcp`,
    state: crypto.randomUUID(),
  });
  const authorize = await SELF.fetch(`${base}/api/auth/oauth2/authorize?${query}`, {
    headers,
    redirect: "manual",
  });
  expect(authorize.status).toBe(302);
  const consentUrl = new URL(z.string().min(1).parse(authorize.headers.get("Location")), base);
  expect(consentUrl.pathname).toBe("/consent");
  const consent = await SELF.fetch(`${base}/api/auth/oauth2/consent`, {
    method: "POST",
    headers,
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  });
  expect(consent.status).toBe(200);
  const { url } = z.object({ url: z.string() }).parse(await consent.json());
  const authorizationCode = z.string().min(1).parse(new URL(url).searchParams.get("code"));

  const formHeaders = {
    Origin: base,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const token = await SELF.fetch(`${base}/api/auth/oauth2/token`, {
    method: "POST",
    headers: formHeaders,
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: appId,
      redirect_uri: callback,
      code: authorizationCode,
      code_verifier: verifier,
      resource: `${base}/mcp`,
    }),
  });
  expect(token.status).toBe(200);
  const { access_token: accessToken, refresh_token: refreshToken } = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
  }).parse(await token.json());
  const rejected = await SELF.fetch(`${base}/api/activity`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(rejected.status).toBe(401);

  const program = 'return "activity-test-output";';
  const run = await SELF.fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "codemode", arguments: { code: program } },
    }),
  });
  expect(run.status).toBe(200);
  const runResult = z.object({ result: toolCallResultSchema }).parse(await run.json());
  expect(runResult.result.isError).not.toBe(true);
  expect(JSON.stringify(runResult)).toContain("activity-test-output");

  const revoke = await SELF.fetch(`${base}/api/auth/oauth2/revoke`, {
    method: "POST",
    headers: formHeaders,
    body: new URLSearchParams({
      client_id: appId,
      token: refreshToken,
      token_type_hint: "refresh_token",
    }),
  });
  expect(revoke.status).toBe(200);

  const consents = await SELF.fetch(`${base}/api/auth/oauth2/get-consents`, { headers });
  expect(consents.status).toBe(200);
  const records = z.array(z.object({ id: z.string(), clientId: z.string() }))
    .parse(await consents.json());
  const consentRecord = records.find((record) => record.clientId === appId);
  if (!consentRecord) throw new Error("Expected consent for the application");
  const removeConsent = await SELF.fetch(`${base}/api/auth/oauth2/delete-consent`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: consentRecord.id }),
  });
  expect(removeConsent.ok).toBe(true);

  await expect.poll(async () => {
    const response = await SELF.fetch(`${base}/api/activity`, { headers });
    expect(response.status).toBe(200);
    const { events } = z.object({
      events: z.array(z.looseObject({ type: z.string(), oauthAppId: z.string().optional() })),
    }).parse(await response.json());
    const stored = JSON.stringify(events);
    for (const value of [
      user.sessionToken,
      authorizationCode,
      accessToken,
      refreshToken,
      "activity-test-output",
    ]) {
      expect(stored).not.toContain(value);
    }
    return events.map(({ type, oauthAppId }) => ({ type, oauthAppId }));
  }).toEqual(expect.arrayContaining([
    { type: "oauth.client_registered", oauthAppId: appId },
    { type: "oauth.consent_stored", oauthAppId: appId },
    { type: "oauth.refresh_revoked", oauthAppId: appId },
    { type: "oauth.consent_removed", oauthAppId: appId },
    { type: "execution.started", oauthAppId: appId },
    { type: "execution.ended", oauthAppId: appId },
  ]));
});
