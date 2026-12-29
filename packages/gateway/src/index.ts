import { Hono, type Context } from "hono";
import { z } from "zod";
import { createGatewayActivity } from "./activity/observe";
import { createAuth, googleProviderConfig, publicGatewayUrl } from "./auth";
import { createDb } from "./db";
import { findDeviceByToken, registerDevice } from "./devices";
import { mcpRouter } from "./mcp";
import { DeviceChannel } from "./deviceChannel";
import type { Env } from "./env";
import { activityRoutes } from "./routes/activity";
import { deviceRoutes } from "./routes/devices";
import { webUi } from "./webUi";

export { DeviceChannel };

const app = new Hono<{ Bindings: Env }>();
const registrationBody = z.object({
  name: z.string().min(1),
  platform: z.string().min(1),
});

app.get("/", (c) => c.redirect("/dashboard"));
app.get("/health", (c) => c.json({ ok: true }));
app.get("/api/auth-providers", (c) =>
  c.json({ google: "google" in googleProviderConfig(c.env) }),
);

app.route("/api", deviceRoutes);
app.route("/api", activityRoutes);
app.route("/", webUi);

app.on(["GET", "POST"], "/api/auth/*", (c) => {
  const activity = createGatewayActivity(c.env, (task) =>
    c.executionCtx.waitUntil(task),
  );
  const auth = createAuth(c.env, new URL(c.req.url).origin, activity);
  return auth.handler(c.req.raw);
});

async function wellKnown(c: Context<{ Bindings: Env }>, suffix: string) {
  const origin = new URL(c.req.url).origin;
  const auth = createAuth(c.env, origin);
  const url = `${publicGatewayUrl(c.env, origin)}/api/auth/.well-known/${suffix}`;
  return auth.handler(new Request(url, c.req.raw));
}

app.get("/.well-known/oauth-authorization-server", (c) =>
  wellKnown(c, "oauth-authorization-server"),
);
app.get("/.well-known/openid-configuration", (c) =>
  wellKnown(c, "openid-configuration"),
);
app.on(
  ["GET", "HEAD"],
  [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ],
  (c) => {
    const auth = createAuth(c.env, new URL(c.req.url).origin);
    return auth.handler(c.req.raw);
  },
);

app.post("/api/devices/register", async (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const body = registrationBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "name and platform are required" }, 400);
  }
  const device = await registerDevice(
    c.env,
    session.user.id,
    body.data.name,
    body.data.platform,
    createGatewayActivity(c.env, (task) => c.executionCtx.waitUntil(task)),
  );
  return c.json(device, 201);
});

app.get("/api/device/ws", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.json({ error: "expected websocket" }, 400);
  }
  const authorization = c.req.header("Authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  if (!token) return c.json({ error: "unauthorized" }, 401);
  const device = await findDeviceByToken(createDb(c.env), token);
  if (!device) return c.json({ error: "unauthorized" }, 401);
  const stub = c.env.DEVICE_CHANNEL.getByName(device.id);
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-device-id", device.id);
  const request = new Request(c.req.raw, { headers });
  return stub.fetch(request);
});

app.route("/", mcpRouter);

export default app;
