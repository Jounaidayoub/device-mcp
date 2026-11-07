import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { Hono } from "hono";
import { handleMcpRequest } from "./mcp.js";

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

  app.get("/health", (c) => c.json({ ok: true }));

  const mcpPost = async (c: { req: { json: () => Promise<unknown> }; json: (v: unknown, s?: number) => Response }) => {
    const body = await c.req.json().catch(() => null);
    const sub = resolveSub(c as never);
    const response = await handleMcpRequest(registry, sub, body);
    if (response === null) return c.json({}, 202);
    return c.json(response);
  };
  app.post("/mcp", mcpPost);
  app.post("/rpc", mcpPost);

  app.get("/ws", (c) =>
    c.json(
      { error: "WebSocket transport not wired yet; use POST /mcp (same RPC shape)." },
      501,
    ),
  );

  return app;
}

export type App = ReturnType<typeof createApp>;
