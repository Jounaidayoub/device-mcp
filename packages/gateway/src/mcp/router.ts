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
import { createGatewaySkillsExtension } from "./skillsProtocol";
import { buildTools } from "./tools";

export const mcpRouter = new Hono<{ Bindings: Env }>();

mcpRouter.all("/mcp", async (c) => {
  const origin = new URL(c.req.url).origin;
  let base: string;
  let config: ReturnType<typeof readGatewayConfig>;
  try {
    base = publicGatewayUrl(c.env, origin);
    config = readGatewayConfig(c.env);
  } catch (error) {
    if (error instanceof GatewayConfigError) {
      return c.json({ error: error.message }, 500);
    }
    throw error;
  }
  const resource = `${base}/mcp`;
  const handler = requireMcpAuthInProcess(
    createAuth(c.env, origin),
    async (request, claims) => {
      const { userId, oauthAppId, authInfo } = identify(request, claims, resource);
      const activity = createGatewayActivity(c.env, (task) =>
        c.executionCtx.waitUntil(task),
      );
      const devices = await loadUserDevices(c.env, userId, {
        callTimeoutMs: config.deviceCallTimeoutMs,
        activity,
      });
      const tools = buildTools(devices, {
        ...config,
        ownerId: userId,
        oauthAppId,
        activity,
      });
      const skillsExtension = createGatewaySkillsExtension(
        devices,
        request.signal,
        { oauthAppId },
      );
      return serveMcp(
        {
          tools,
          skillsExtension,
        },
        request,
        authInfo,
      );
    },
    { resource, issuer: `${base}/api/auth` },
  );
  return handler(c.req.raw);
});
