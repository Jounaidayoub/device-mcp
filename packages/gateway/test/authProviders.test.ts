import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import app from "../src/index.js";

describe("auth provider availability", () => {
  it("returns only Google availability before the auth wildcard", async () => {
    const gatewayEnv = env as unknown as Env;
    const response = await app.request("/api/auth-providers", {}, gatewayEnv);
    expect(response.status).toBe(200);
    const body = await response.json() as { google: boolean };
    expect(body).toEqual({
      google: Boolean(
        gatewayEnv.GOOGLE_CLIENT_ID?.trim() &&
          gatewayEnv.GOOGLE_CLIENT_SECRET?.trim(),
      ),
    });
  });
});
