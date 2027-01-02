import { Hono } from "hono";
import { z } from "zod";
import type { DeviceInfo } from "@device-mcp/core";
import { createGatewayActivity } from "../activity/observe";
import { createAuth } from "../auth";
import { createDb } from "../db";
import {
  findDeviceByToken,
  findOwnedActiveDevice,
  listActiveDevices,
  listDisabledMcpServersForDevice,
  listDisabledMcpServersForOwner,
  revokeDeviceById,
  revokeOwnedDevice,
  setOwnedDeviceMcpServerEnabled,
} from "../devices";
import { readGatewayConfig, type Env } from "../env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

const mcpServerSettingBody = z.object({
  name: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  enabled: z.boolean(),
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function probeDevice(env: Env, id: string): Promise<DeviceInfo | null> {
  const channels = env.DEVICE_CHANNEL as unknown as ChannelNamespace;
  const onlineTimeoutMs = readGatewayConfig(env).onlineProbeTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), onlineTimeoutMs);
  });
  try {
    return await Promise.race([
      channels
        .getByName(id)
        .describe()
        .catch(() => null),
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
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const [devices, disabledByDevice] = await Promise.all([
    listActiveDevices(c.env, session.user.id),
    listDisabledMcpServersForOwner(c.env, session.user.id),
  ]);
  const infos = await Promise.all(
    devices.map((device) => probeDevice(c.env, device.id)),
  );
  return c.json(
    devices.map((device, index) => {
      const info = infos[index] ?? null;
      const disabled = disabledByDevice.get(device.id) ?? new Set<string>();
      return {
        id: device.id,
        name: device.name,
        platform: device.platform,
        createdAt: device.createdAt,
        online: info !== null,
        mcpSummary: info?.mcpServers
          ? {
              total: info.mcpServers.length,
              enabled: info.mcpServers.filter(
                (server) => !disabled.has(server.name),
              ).length,
            }
          : null,
      };
    }),
  );
});

deviceRoutes.get("/devices/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const device = await findOwnedActiveDevice(
    c.env,
    c.req.param("id"),
    session.user.id,
  );
  if (!device) return c.json({ error: "not found" }, 404);
  const [info, disabled] = await Promise.all([
    probeDevice(c.env, device.id),
    listDisabledMcpServersForDevice(c.env, device.id),
  ]);
  const toolsByName = new Map(
    (info?.tools ?? []).map((tool) => [tool.name, tool]),
  );
  const liveServers = [...(info?.mcpServers ?? [])]
    .sort((left, right) => compareText(left.name, right.name))
    .map((server) => ({
      name: server.name,
      ...(server.title ? { title: server.title } : {}),
      ...(server.description ? { description: server.description } : {}),
      hasInstructions: server.hasInstructions,
      ...(server.instructionsSummary
        ? { instructionsSummary: server.instructionsSummary }
        : {}),
      connected: true,
      enabled: !disabled.has(server.name),
      tools: server.tools.map((toolName) => ({
        name: toolName,
        description: toolsByName.get(toolName)?.description ?? "",
      })),
    }));
  const liveNames = new Set(liveServers.map((server) => server.name));
  const disconnectedOverrides = [...disabled]
    .filter((name) => !liveNames.has(name))
    .sort(compareText)
    .map((name) => ({
      name,
      hasInstructions: false,
      connected: false,
      enabled: false,
      tools: [],
    }));
  return c.json({
    id: device.id,
    name: device.name,
    platform: device.platform,
    createdAt: device.createdAt,
    online: info !== null,
    mcpCatalogSupported: info === null ? null : info.mcpServers !== undefined,
    mcpServers: [...liveServers, ...disconnectedOverrides],
  });
});

deviceRoutes.patch("/devices/:id/mcp-servers", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const body = mcpServerSettingBody.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!body.success) {
    return c.json({ error: "name and enabled are required" }, 400);
  }
  const updated = await setOwnedDeviceMcpServerEnabled(
    c.env,
    c.req.param("id"),
    session.user.id,
    body.data.name,
    body.data.enabled,
  );
  if (!updated) return c.json({ error: "not found" }, 404);
  return c.json({ name: body.data.name, enabled: body.data.enabled });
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
