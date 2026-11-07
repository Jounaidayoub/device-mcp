import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { cors } from "hono/cors";
import { Hono } from "hono";
import {
  AuthError,
  createAuth,
  createVerifier,
  type AuthInstance,
  type McpVerifier,
} from "./auth.js";
import { authInfoForSub, createMcpServer, MCP_RESOURCE } from "./mcp.js";

export const MCP_RESOURCE_URL = new URL(MCP_RESOURCE);

export function resolveSub(c: {
  req: { header: (name: string) => string | undefined };
}): string {
  const header = c.req.header("x-sub");
  if (header && header.length > 0) return header;
  const auth = c.req.header("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");
  if (bearer.startsWith("dev:")) return bearer.slice(4) || "stub-user";
  return "stub-user";
}

export function seedRegistry(sub = "stub-user"): DeviceRegistry {
  const registry = new DeviceRegistry();
  const { record } = createFakeDevice({
    id: "seed-device",
    name: "seed-device",
    platform: process.platform,
    tools: ["read", "bash", "edit", "write"],
    ownerId: sub,
  });
  registry.register(record);
  return registry;
}

export interface AppOptions {
  auth?: AuthInstance;
  verifier?: McpVerifier;
  authStub?: boolean;
}

export function createApp(
  registry: DeviceRegistry = seedRegistry(),
  options: AppOptions = {},
) {
  const app = new Hono();
  const authStub = options.authStub ?? process.env.AUTH_STUB === "1";

  const authInstance =
    options.auth ?? (authStub ? undefined : createAuth());
  let verifierPromise = options.verifier
    ? Promise.resolve(options.verifier)
    : authInstance
      ? createVerifier(authInstance)
      : undefined;

  const mcpHandler = createMcpHandler(
    () => createMcpServer(registry),
    { legacy: "reject" },
  );

  if (authInstance) {
    const trustedOrigins = (process.env.TRUSTED_ORIGIN ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean);
    app.use(
      "/api/auth/*",
      cors({
        origin: trustedOrigins.length > 0 ? trustedOrigins : [],
        credentials: true,
      }),
    );
    app.all("/api/auth/*", (c) => authInstance.auth.handler(c.req.raw));
    app.all("/.well-known/*", (c) => authInstance.auth.handler(c.req.raw));
  }

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/mcp", async (c) => {
    if (authStub || !authInstance) {
      return mcpHandler.fetch(c.req.raw, {
        authInfo: authInfoForSub(resolveSub(c)),
      });
    }
    const token = c.req.header("authorization")?.trim()
      ? c.req.header("authorization")!
      : "";
    const bearer = token.replace(/^Bearer\s+/i, "");
    if (!bearer) {
      return c.json({ error: "authentication required" }, 401);
    }
    verifierPromise ??= createVerifier(authInstance);
    try {
      const verifier = await verifierPromise;
      const { sub, azp } = await verifier.verify(bearer);
      return mcpHandler.fetch(c.req.raw, {
        authInfo: { token: bearer, clientId: azp, scopes: [], extra: { sub } },
      });
    } catch (cause) {
      if (cause instanceof AuthError) {
        return c.json({ error: cause.message }, cause.status);
      }
      return c.json({ error: "authentication failed" }, 401);
    }
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
