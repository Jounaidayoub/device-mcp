import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { DeviceChannel } from "../src/deviceChannel.js";

const BASE = "http://localhost:8787";

export interface TestUser {
  email: string;
  password: string;
  sessionToken: string;
}

export interface RegisteredDevice {
  id: string;
  name: string;
  platform: string;
  token: string;
}

export function testEmail(tag: string): string {
  return `${tag}-${crypto.randomUUID()}@example.com`;
}

export async function createUser(tag = "user"): Promise<TestUser> {
  const email = testEmail(tag);
  const password = "Test-Password-123!";
  const response = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { Origin: BASE, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test User", email, password }),
  });
  const body = (await response.json()) as { token?: unknown };
  if (response.status !== 200 || typeof body.token !== "string") {
    throw new Error(`sign-up failed with status ${response.status}`);
  }
  return { email, password, sessionToken: body.token };
}

export async function registerDevice(
  sessionToken: string,
  name = "test-host",
  platform = "linux",
): Promise<RegisteredDevice> {
  const response = await SELF.fetch(`${BASE}/api/devices/register`, {
    method: "POST",
    headers: {
      Origin: BASE,
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ name, platform }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (
    response.status !== 201 ||
    typeof body.id !== "string" ||
    typeof body.token !== "string"
  ) {
    throw new Error(`register failed with status ${response.status}`);
  }
  return {
    id: body.id,
    name: String(body.name),
    platform: String(body.platform),
    token: body.token,
  };
}

export async function hashDeviceToken(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  owner_id: string;
  token_hash: string;
  active: number;
  revoked_at: number | null;
}

export async function getDeviceRow(deviceId: string): Promise<DeviceRow> {
  const result = await env.DB.prepare(
    "SELECT id, name, platform, owner_id, token_hash, active, revoked_at FROM device WHERE id = ?",
  )
    .bind(deviceId)
    .first();
  return result as unknown as DeviceRow;
}

export async function listDevices(sessionToken: string): Promise<unknown[]> {
  const response = await SELF.fetch(`${BASE}/api/devices`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  const body = (await response.json()) as unknown[];
  if (response.status !== 200) {
    throw new Error(`list failed with status ${response.status}`);
  }
  return body;
}

export async function fetchDeviceWs(
  deviceToken: string,
): Promise<Response | null> {
  const response = await SELF.fetch(`${BASE}/api/device/ws`, {
    headers: {
      Upgrade: "websocket",
      Authorization: `Bearer ${deviceToken}`,
    },
  });
  if (response.status === 101) return response;
  return response;
}

export async function connectDeviceChannel(
  deviceId: string,
  helloInfo: {
    id: string;
    name: string;
    platform: string;
    tools: Array<{ name: string; description: string; inputSchema: object }>;
  },
): Promise<WebSocket> {
  const stub = env.DEVICE_CHANNEL.getByName(deviceId);
  const response = await stub.fetch(
    new Request(`${BASE}/api/device/ws`, {
      headers: { Upgrade: "websocket" },
    }),
  );
  if (response.status !== 101 || !response.webSocket) {
    throw new Error(
      `device channel upgrade failed with status ${response.status}`,
    );
  }
  const client = response.webSocket;
  (client as unknown as { accept(): void }).accept();
  client.send(
    JSON.stringify({ type: "hello", info: helloInfo }),
  );
  return client;
}

export function waitForClose(
  socket: WebSocket,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("close timeout")), 3000);
    socket.addEventListener(
      "close",
      (event) => {
        clearTimeout(timer);
        resolve({ code: event.code, reason: event.reason });
      },
      { once: true },
    );
  });
}

export async function waitForOnline(
  stub: DurableObjectStub<DeviceChannel>,
  want: boolean,
): Promise<unknown> {
  const deadline = Date.now() + 3000;
  let last: unknown = null;
  while (Date.now() < deadline) {
    last = await (
      stub as unknown as { describe(): Promise<unknown> }
    ).describe();
    if (last !== null === want) return last;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`online state ${want} timed out`);
}
