import { Hono } from "hono";
import type { Env } from "./env";

const pages = new Set([
  "/sign-in",
  "/sign-up",
  "/consent",
  "/device",
  "/dashboard",
]);

export const testUi = new Hono<{ Bindings: Env }>();

for (const path of pages) {
  testUi.get(path, (c) => {
    const assetUrl = new URL(c.req.url);
    assetUrl.pathname = path;
    return c.env.ASSETS.fetch(new Request(assetUrl, c.req.raw));
  });
}
