import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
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

export function createApp(registry: DeviceRegistry = seedRegistry()) {
  const app = new Hono();

  const mcpHandler = createMcpHandler(
    () => createMcpServer(registry),
    { legacy: "reject" },
  );

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/mcp", (c) =>
    mcpHandler.fetch(c.req.raw, { authInfo: authInfoForSub(resolveSub(c)) }),
  );

  app.get("/ws", (c) =>
    c.json(
      { error: "WebSocket transport not wired yet; use POST /mcp (same RPC shape)." },
      501,
    ),
  );

  return app;
}

export type App = ReturnType<typeof createApp>;
