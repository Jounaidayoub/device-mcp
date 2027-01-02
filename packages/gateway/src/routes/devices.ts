import { Hono } from "hono";
import { z } from "zod";
import { createGatewayActivity } from "../activity/observe";
import { createAuth } from "../auth";
import { probeDevice } from "../channelClient";
import { createDb } from "../db";
import {
  findDeviceByToken,
  findOwnedActiveDevice,
  listActiveDevices,
  listDisabledMcpServersForDevice,
  listDisabledMcpServersForOwner,
  listDisabledSkillsForDevice,
  listDisabledSkillsForOwner,
  revokeDeviceById,
  revokeOwnedDevice,
  setOwnedDeviceMcpServerEnabled,
  setOwnedDeviceSkillEnabled,
} from "../devices";
import { type Env } from "../env";

const visibilitySettingBody = z.object({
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

function bearerToken(header: string | undefined): string {
  return header?.startsWith("Bearer ") ? header.slice(7) : "";
}

export const deviceRoutes = new Hono<{ Bindings: Env }>();

deviceRoutes.get("/devices", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const [devices, disabledMcpByDevice, disabledSkillsByDevice] = await Promise.all([
    listActiveDevices(c.env, session.user.id),
    listDisabledMcpServersForOwner(c.env, session.user.id),
    listDisabledSkillsForOwner(c.env, session.user.id),
  ]);
  const infos = await Promise.all(
    devices.map((device) => probeDevice(c.env, device.id)),
  );
  return c.json(
    devices.map((device, index) => {
      const info = infos[index] ?? null;
      const disabledMcp = disabledMcpByDevice.get(device.id) ?? new Set<string>();
      const disabledSkills = disabledSkillsByDevice.get(device.id) ?? new Set<string>();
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
                (server) => !disabledMcp.has(server.name),
              ).length,
            }
          : null,
        skillSummary: info?.skills
          ? {
              total: info.skills.length,
              enabled: info.skills.filter(
                (skill) => !disabledSkills.has(skill.name),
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
  const [info, disabledMcp, disabledSkills] = await Promise.all([
    probeDevice(c.env, device.id),
    listDisabledMcpServersForDevice(c.env, device.id),
    listDisabledSkillsForDevice(c.env, device.id),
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
      enabled: !disabledMcp.has(server.name),
      tools: server.tools.map((toolName) => ({
        name: toolName,
        description: toolsByName.get(toolName)?.description ?? "",
      })),
    }));
  const liveServerNames = new Set(liveServers.map((server) => server.name));
  const disconnectedMcpOverrides = [...disabledMcp]
    .filter((name) => !liveServerNames.has(name))
    .sort(compareText)
    .map((name) => ({
      name,
      hasInstructions: false,
      connected: false,
      enabled: false,
      tools: [],
    }));
  const liveSkills = [...(info?.skills ?? [])]
    .sort((left, right) => compareText(left.name, right.name))
    .map((skill) => ({
      name: skill.name,
      description: skill.description,
      connected: true,
      enabled: !disabledSkills.has(skill.name),
      files: skill.files.map((file) => ({ path: file.path, size: file.size })),
    }));
  const liveSkillNames = new Set(liveSkills.map((skill) => skill.name));
  const disconnectedSkillOverrides = [...disabledSkills]
    .filter((name) => !liveSkillNames.has(name))
    .sort(compareText)
    .map((name) => ({
      name,
      description: "",
      connected: false,
      enabled: false,
      files: [],
    }));
  return c.json({
    id: device.id,
    name: device.name,
    platform: device.platform,
    createdAt: device.createdAt,
    online: info !== null,
    mcpCatalogSupported: info === null ? null : info.mcpServers !== undefined,
    mcpServers: [...liveServers, ...disconnectedMcpOverrides],
    skillCatalogSupported: info === null ? null : info.skills !== undefined,
    skills: [...liveSkills, ...disconnectedSkillOverrides],
  });
});

deviceRoutes.patch("/devices/:id/mcp-servers", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const body = visibilitySettingBody.safeParse(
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

deviceRoutes.patch("/devices/:id/skills", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const body = visibilitySettingBody.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!body.success) {
    return c.json({ error: "name and enabled are required" }, 400);
  }
  const updated = await setOwnedDeviceSkillEnabled(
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
