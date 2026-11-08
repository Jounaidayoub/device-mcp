import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./db/schema";
import type { Env } from "./env";

export function createAuth(env: Env, origin: string) {
  const publicGatewayUrl = (env.PUBLIC_GATEWAY_URL ?? origin).replace(/\/$/, "");
  const db = drizzle(env.DB);
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: `${publicGatewayUrl}/api/auth`,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      bearer(),
      jwt(),
      deviceAuthorization({
        verificationUri: "/device",
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${publicGatewayUrl}/mcp`,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
