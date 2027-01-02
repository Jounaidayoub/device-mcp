import { and, eq, type SQL } from "drizzle-orm";
import type { GatewayActivity } from "./activity/events";
import { createDb, type Db } from "./db";
import { deviceMcpSettings, deviceSkillSettings, devices } from "./db/schema";
import type { Env } from "./env";

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashDeviceToken(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function generateDeviceToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function findDeviceByToken(db: Db, token: string) {
  const tokenHash = await hashDeviceToken(token);
  const rows = await db
    .select()
    .from(devices)
    .where(and(eq(devices.tokenHash, tokenHash), eq(devices.active, true)))
    .limit(1);
  return rows[0] ?? null;
}

export interface DeviceOwnerRecord {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly ownerId: string;
}

export async function findDeviceOwnerById(
  env: Env,
  id: string,
): Promise<DeviceOwnerRecord | null> {
  const db = createDb(env);
  const rows = await db
    .select({
      id: devices.id,
      name: devices.name,
      platform: devices.platform,
      ownerId: devices.ownerId,
    })
    .from(devices)
    .where(eq(devices.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function registerDevice(
  env: Env,
  ownerId: string,
  name: string,
  platform: string,
  observer?: GatewayActivity,
) {
  const id = crypto.randomUUID();
  const token = generateDeviceToken();
  const tokenHash = await hashDeviceToken(token);
  const db = createDb(env);
  await db.insert(devices).values({
    id,
    name,
    platform,
    ownerId,
    createdAt: new Date(),
    tokenHash,
  });
  observer?.publish({
    type: "device.registered",
    at: Date.now(),
    ownerId,
    deviceId: id,
    deviceName: name,
    platform,
  });
  return { id, name, platform, token };
}

export async function listActiveDevices(env: Env, ownerId: string) {
  const db = createDb(env);
  return db
    .select({
      id: devices.id,
      name: devices.name,
      platform: devices.platform,
      createdAt: devices.createdAt,
    })
    .from(devices)
    .where(and(eq(devices.ownerId, ownerId), eq(devices.active, true)));
}

export async function findOwnedActiveDevice(
  env: Env,
  id: string,
  ownerId: string,
) {
  const db = createDb(env);
  const rows = await db
    .select({
      id: devices.id,
      name: devices.name,
      platform: devices.platform,
      createdAt: devices.createdAt,
    })
    .from(devices)
    .where(
      and(
        eq(devices.id, id),
        eq(devices.ownerId, ownerId),
        eq(devices.active, true),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listDisabledMcpServersForOwner(
  env: Env,
  ownerId: string,
): Promise<Map<string, Set<string>>> {
  const db = createDb(env);
  const rows = await db
    .select({
      deviceId: deviceMcpSettings.deviceId,
      serverName: deviceMcpSettings.serverName,
    })
    .from(deviceMcpSettings)
    .innerJoin(devices, eq(deviceMcpSettings.deviceId, devices.id))
    .where(
      and(
        eq(devices.ownerId, ownerId),
        eq(devices.active, true),
        eq(deviceMcpSettings.enabled, false),
      ),
    );
  const result = new Map<string, Set<string>>();
  for (const row of rows) {
    let set = result.get(row.deviceId);
    if (!set) {
      set = new Set<string>();
      result.set(row.deviceId, set);
    }
    set.add(row.serverName);
  }
  return result;
}

export async function listDisabledMcpServersForDevice(
  env: Env,
  deviceId: string,
): Promise<Set<string>> {
  const db = createDb(env);
  const rows = await db
    .select({ serverName: deviceMcpSettings.serverName })
    .from(deviceMcpSettings)
    .where(
      and(
        eq(deviceMcpSettings.deviceId, deviceId),
        eq(deviceMcpSettings.enabled, false),
      ),
    );
  return new Set(rows.map((row) => row.serverName));
}

export async function setOwnedDeviceMcpServerEnabled(
  env: Env,
  deviceId: string,
  ownerId: string,
  serverName: string,
  enabled: boolean,
): Promise<boolean> {
  const device = await findOwnedActiveDevice(env, deviceId, ownerId);
  if (!device) return false;
  const db = createDb(env);
  if (enabled) {
    await db
      .delete(deviceMcpSettings)
      .where(
        and(
          eq(deviceMcpSettings.deviceId, deviceId),
          eq(deviceMcpSettings.serverName, serverName),
        ),
      );
  } else {
    const now = new Date();
    await db
      .insert(deviceMcpSettings)
      .values({
        deviceId,
        serverName,
        enabled: false,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [deviceMcpSettings.deviceId, deviceMcpSettings.serverName],
        set: {
          enabled: false,
          updatedAt: now,
        },
      });
  }
  await env.DEVICE_CHANNEL.getByName(deviceId)
    .markCatalogChanged()
    .catch(() => {});
  return true;
}

export async function listDisabledSkillsForOwner(
  env: Env,
  ownerId: string,
): Promise<Map<string, Set<string>>> {
  const db = createDb(env);
  const rows = await db
    .select({
      deviceId: deviceSkillSettings.deviceId,
      skillName: deviceSkillSettings.skillName,
    })
    .from(deviceSkillSettings)
    .innerJoin(devices, eq(deviceSkillSettings.deviceId, devices.id))
    .where(
      and(
        eq(devices.ownerId, ownerId),
        eq(devices.active, true),
        eq(deviceSkillSettings.enabled, false),
      ),
    );
  const result = new Map<string, Set<string>>();
  for (const row of rows) {
    let set = result.get(row.deviceId);
    if (!set) {
      set = new Set<string>();
      result.set(row.deviceId, set);
    }
    set.add(row.skillName);
  }
  return result;
}

export async function listDisabledSkillsForDevice(
  env: Env,
  deviceId: string,
): Promise<Set<string>> {
  const db = createDb(env);
  const rows = await db
    .select({ skillName: deviceSkillSettings.skillName })
    .from(deviceSkillSettings)
    .where(
      and(
        eq(deviceSkillSettings.deviceId, deviceId),
        eq(deviceSkillSettings.enabled, false),
      ),
    );
  return new Set(rows.map((row) => row.skillName));
}

export async function setOwnedDeviceSkillEnabled(
  env: Env,
  deviceId: string,
  ownerId: string,
  skillName: string,
  enabled: boolean,
): Promise<boolean> {
  const device = await findOwnedActiveDevice(env, deviceId, ownerId);
  if (!device) return false;
  const db = createDb(env);
  if (enabled) {
    await db
      .delete(deviceSkillSettings)
      .where(
        and(
          eq(deviceSkillSettings.deviceId, deviceId),
          eq(deviceSkillSettings.skillName, skillName),
        ),
      );
  } else {
    const now = new Date();
    await db
      .insert(deviceSkillSettings)
      .values({
        deviceId,
        skillName,
        enabled: false,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [deviceSkillSettings.deviceId, deviceSkillSettings.skillName],
        set: {
          enabled: false,
          updatedAt: now,
        },
      });
  }
  await env.DEVICE_CHANNEL.getByName(deviceId)
    .markCatalogChanged()
    .catch(() => {});
  return true;
}

async function revoke(
  env: Env,
  where: SQL | undefined,
  observer?: GatewayActivity,
): Promise<DeviceOwnerRecord | null> {
  const db = createDb(env);
  const rows = await db
    .update(devices)
    .set({ active: false, revokedAt: new Date() })
    .where(where)
    .returning({
      id: devices.id,
      name: devices.name,
      platform: devices.platform,
      ownerId: devices.ownerId,
    });
  const device = rows[0];
  if (!device) return null;
  try {
    await env.DEVICE_CHANNEL.getByName(device.id).revoke();
  } catch {}
  observer?.publish({
    type: "device.revoked",
    at: Date.now(),
    ownerId: device.ownerId,
    deviceId: device.id,
    deviceName: device.name,
    platform: device.platform,
  });
  return device;
}

export function revokeOwnedDevice(
  env: Env,
  id: string,
  ownerId: string,
  observer?: GatewayActivity,
): Promise<boolean> {
  return revoke(
    env,
    and(eq(devices.id, id), eq(devices.ownerId, ownerId)),
    observer,
  ).then((device) => device !== null);
}

export function revokeDeviceById(
  env: Env,
  id: string,
  observer?: GatewayActivity,
): Promise<boolean> {
  return revoke(env, eq(devices.id, id), observer).then(
    (device) => device !== null,
  );
}
