import { Hono } from "hono";
import { createGatewayActivity } from "../activity/observe";
import { createAuth, publicGatewayUrl } from "../auth";
import {
  GatewayConfigError,
  readGatewayConfig,
  type Env,
} from "../env";
import { requireMcpAuthInProcess } from "./auth";
import { identify } from "./claims";
import { loadUserDevices } from "./devices";
import { serveMcp } from "./serve";
import { buildTools } from "./tools";

export const mcpRouter = new Hono<{ Bindings: Env }>();

mcpRouter.all("/mcp", async (c) => {
  const origin = new URL(c.req.url).origin;
  const base = publicGatewayUrl(c.env, origin);
  const resource = `${base}/mcp`;
  let config: ReturnType<typeof readGatewayConfig>;
  try {
    config = readGatewayConfig(c.env);
  } catch (error) {
    if (error instanceof GatewayConfigError) {
      return c.json({ error: error.message }, 500);
    }
    throw error;
  }
  const handler = requireMcpAuthInProcess(
    createAuth(c.env, origin),
    async (request, claims) => {
      const { userId, authInfo } = identify(request, claims, resource);
      const oauthAppId = typeof claims.azp === "string" ? claims.azp : undefined;
      const activity = createGatewayActivity(c.env, (task) =>
        c.executionCtx.waitUntil(task),
      );
      const devices = await loadUserDevices(c.env, userId, {
        callTimeoutMs: config.deviceCallTimeoutMs,
        activity,
      });
      return serveMcp(
        buildTools(devices, {
          ...config,
          ownerId: userId,
          oauthAppId,
          activity,
        }),
        request,
        authInfo,
      );
    },
    { resource, issuer: `${base}/api/auth` },
  );
  return handler(c.req.raw);
});
