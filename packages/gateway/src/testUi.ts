import { Hono } from "hono";
import { createAuth } from "./auth";
import { listOwnerDevices } from "./devices";
import type { Env } from "./env";

const pages = new Set([
  "/sign-in",
  "/sign-up",
  "/consent",
  "/device",
  "/dashboard",
]);

export const testUi = new Hono<{ Bindings: Env }>();

testUi.get("/devices", async (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const devices = await listOwnerDevices(c.env, session.user.id);
  return c.json(
    devices.map(({ id, name, platform, createdAt }) => ({
      id,
      name,
      platform,
      createdAt,
    })),
  );
});

for (const path of pages) {
  testUi.get(path, (c) => {
    const assetUrl = new URL(c.req.url);
    assetUrl.pathname = path;
    return c.env.ASSETS.fetch(new Request(assetUrl, c.req.raw));
  });
}
