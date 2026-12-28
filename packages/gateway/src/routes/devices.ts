import { Hono } from "hono";
import type { DeviceInfo } from "@device-mcp/core";
import { createGatewayActivity } from "../activity/observe";
import { createAuth } from "../auth";
import { createDb } from "../db";
import {
  findDeviceByToken,
  listActiveDevices,
  revokeDeviceById,
  revokeOwnedDevice,
} from "../devices";
import { readGatewayConfig, type Env } from "../env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

async function isOnline(env: Env, id: string): Promise<boolean> {
  const channels = env.DEVICE_CHANNEL as unknown as ChannelNamespace;
  const onlineTimeoutMs = readGatewayConfig(env).onlineProbeTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), onlineTimeoutMs);
  });
  try {
    return await Promise.race([
      channels
        .getByName(id)
        .describe()
        .then((info) => info !== null)
        .catch(() => false),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function bearerToken(header: string | undefined): string {
  return header?.startsWith("Bearer ") ? header.slice(7) : "";
}

export const deviceRoutes = new Hono<{ Bindings: Env }>();

deviceRoutes.get("/devices", async (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const devices = await listActiveDevices(c.env, session.user.id);
  const online = await Promise.all(
    devices.map((device) => isOnline(c.env, device.id)),
  );
  return c.json(
    devices.map((device, index) => ({
      id: device.id,
      name: device.name,
      platform: device.platform,
      createdAt: device.createdAt,
      online: online[index] ?? false,
    })),
  );
});

deviceRoutes.delete("/devices/:id", async (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const revoked = await revokeOwnedDevice(
    c.env,
    c.req.param("id"),
    session.user.id,
    createGatewayActivity(c.env, (task) => c.executionCtx.waitUntil(task)),
  );
  if (!revoked) return c.json({ error: "not found" }, 404);
  return c.body(null, 204);
});

deviceRoutes.delete("/device/self", async (c) => {
  const token = bearerToken(c.req.header("Authorization"));
  if (!token) return c.json({ error: "unauthorized" }, 401);
  const device = await findDeviceByToken(createDb(c.env), token);
  if (!device) return c.json({ error: "unauthorized" }, 401);
  await revokeDeviceById(
    c.env,
    device.id,
    createGatewayActivity(c.env, (task) => c.executionCtx.waitUntil(task)),
  );
  return c.body(null, 204);
});
