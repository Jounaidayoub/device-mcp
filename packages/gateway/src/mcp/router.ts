import { Hono } from "hono";
import { createAuth, publicGatewayUrl } from "../auth";
import type { Env } from "../env";
import { requireMcpAuthInProcess } from "./auth";
import { identify } from "./claims";
import { loadUserDevices } from "./devices";
import { serveMcp } from "./serve";
import { buildTools } from "./tools";

export const mcpRouter = new Hono<{ Bindings: Env }>();

mcpRouter.all("/mcp", (c) => {
  const origin = new URL(c.req.url).origin;
  const base = publicGatewayUrl(c.env, origin);
  const resource = `${base}/mcp`;
  const handler = requireMcpAuthInProcess(
    createAuth(c.env, origin),
    async (request, claims) => {
      const { userId, authInfo } = identify(request, claims, resource);
      const devices = await loadUserDevices(c.env, userId);
      return serveMcp(buildTools(devices), request, authInfo);
    },
    { resource, issuer: `${base}/api/auth` },
  );
  return handler(c.req.raw);
});
