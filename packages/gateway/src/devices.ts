import { and, eq, type SQL } from "drizzle-orm";
import { createDb, type Db } from "./db";
import { devices } from "./db/schema";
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

export async function registerDevice(
  env: Env,
  ownerId: string,
  name: string,
  platform: string,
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

async function revoke(env: Env, where: SQL | undefined): Promise<boolean> {
  const db = createDb(env);
  const rows = await db
    .update(devices)
    .set({ active: false, revokedAt: new Date() })
    .where(where)
    .returning({ id: devices.id });
  const id = rows[0]?.id;
  if (!id) return false;
  try {
    await env.DEVICE_CHANNEL.getByName(id).revoke();
  } catch {}
  return true;
}

export function revokeOwnedDevice(env: Env, id: string, ownerId: string) {
  return revoke(env, and(eq(devices.id, id), eq(devices.ownerId, ownerId)));
}

export function revokeDeviceById(env: Env, id: string) {
  return revoke(env, eq(devices.id, id));
}
