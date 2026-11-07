import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { authInfoForSub, createMcpServer } from "./mcp.js";

const PROTO = "2026-07-28";

function resolveSub(req: Request): string {
  const header = req.headers.get("x-sub");
  if (header && header.length > 0) return header;
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");
  if (bearer.startsWith("dev:")) return bearer.slice(4) || "stub-user";
  return "stub-user";
}

function seedRegistry(sub: string): DeviceRegistry {
  const registry = new DeviceRegistry();
  const { record } = createFakeDevice({
    id: "seed-device",
    name: "seed-device",
    platform: "workers",
    tools: ["read", "bash", "edit", "write"],
    ownerId: sub,
  });
  registry.register(record);
  return registry;
}

export function createWorkerApp() {
  const app = new Hono();
  const registry = seedRegistry("stub-user");
  const mcpHandler = createMcpHandler(() => createMcpServer(registry), {
    legacy: "reject",
  });
  app.get("/health", (c) => c.json({ ok: true, runtime: "workers" }));
  app.post("/mcp", async (c) => {
    return mcpHandler.fetch(c.req.raw, { authInfo: authInfoForSub(resolveSub(c.req.raw)) });
  });
  return app;
}

const workerApp = createWorkerApp();

export default {
  fetch: (req: Request) => workerApp.fetch(req),
  PROTOCOL: PROTO,
};
