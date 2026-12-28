import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { createDb } from "./db";
import * as schema from "./db/schema";
import type { Env } from "./env";

export function publicGatewayUrl(env: Env, origin: string) {
  const configured = env.PUBLIC_GATEWAY_URL?.trim();
  return configured ? configured.replace(/\/$/, "") : origin;
}

export function createAuth(env: Env, origin: string) {
  const base = publicGatewayUrl(env, origin);
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: `${base}/api/auth`,
    disabledPaths: ["/token"],
    database: drizzleAdapter(createDb(env), {
      provider: "sqlite",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      bearer(),
      jwt({ disableSettingJwtHeader: true }),
      deviceAuthorization({}),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${base}/mcp`,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultResources: [`${base}/mcp`],
        clientRegistrationAllowedResources: [`${base}/mcp`],
        clientRegistrationRequirePKCE: true,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
