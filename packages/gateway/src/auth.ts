import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { z } from "zod";
import type { GatewayActivity } from "./activity/events";
import { observeOAuthWrites } from "./activity/oauth";
import { createDb } from "./db";
import * as schema from "./db/schema";
import { GatewayConfigError, type Env } from "./env";

const publicGatewayUrlSchema = z.string().trim().refine((value) => {
  if (!value) return true;
  const url = URL.parse(value);
  return url !== null && /^https?:\/\//i.test(value) &&
    !url.username && !url.password && !/[?#\\]/.test(value);
}).optional();

export function publicGatewayUrl(env: Env, origin: string) {
  const configured = publicGatewayUrlSchema.safeParse(env.PUBLIC_GATEWAY_URL);
  if (!configured.success) {
    throw new GatewayConfigError("PUBLIC_GATEWAY_URL must be an HTTP or HTTPS base URL without credentials, a query, or a fragment");
  }
  return configured.data ? configured.data.replace(/\/$/, "") : origin;
}

export function createAuth(env: Env, origin: string, activity?: GatewayActivity) {
  const base = publicGatewayUrl(env, origin);
  const database = drizzleAdapter(createDb(env), { provider: "sqlite", schema });
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: `${base}/api/auth`,
    disabledPaths: ["/token"],
    database: activity
      ? (options) => observeOAuthWrites(database(options), activity)
      : database,
    emailAndPassword: {
      enabled: true,
    },
    socialProviders: googleProviderConfig(env),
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

export function googleProviderConfig(env: Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return {};
  return {
    google: {
      clientId,
      clientSecret,
      scope: ["openid", "email", "profile"],
      includeGrantedScopes: false,
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
