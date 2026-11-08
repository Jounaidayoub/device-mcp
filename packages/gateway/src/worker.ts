import { createFakeDevice, DeviceRegistry, InvalidWireError } from "@device-mcp/core";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { HttpDeviceConnection } from "@device-mcp/transport/http-client";
import { Hono } from "hono";
import { authInfoForSub, createMcpServer } from "./mcp.js";

const PROTO = "2026-07-28";

export interface WorkerEnv {
  DEVICES_JSON?: string;
  AUTH_STUB?: string;
}

export function stubAuthEnabled(env: WorkerEnv): boolean {
  return env.AUTH_STUB === "1";
}

function resolveSub(req: Request): string | undefined {
  const header = req.headers.get("x-sub");
  if (header && header.length > 0) return header;
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");
  if (bearer.startsWith("dev:")) return bearer.slice(4) || "stub-user";
  return undefined;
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

interface DeviceEntry {
  id: string;
  name?: string;
  platform?: string;
  url: string;
  token?: string;
  ownerId: string;
}

const deviceEntrySchema = {
  id: "string",
  url: "string",
  ownerId: "string",
} as const;

function parseDevicesJson(raw: string): DeviceEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new InvalidWireError("DEVICES_JSON is not valid JSON", cause);
  }
  if (!Array.isArray(parsed)) {
    throw new InvalidWireError("DEVICES_JSON must be an array");
  }
  for (const entry of parsed as Record<string, unknown>[]) {
    for (const key of Object.keys(deviceEntrySchema)) {
      if (typeof entry[key] !== "string" || (entry[key] as string).length === 0) {
        throw new InvalidWireError(`DEVICES_JSON entry missing field: ${key}`);
      }
    }
  }
  return parsed as DeviceEntry[];
}

export function registryFromEnv(env: {
  DEVICES_JSON?: string;
  sub?: string;
}): DeviceRegistry {
  const raw = env.DEVICES_JSON;
  const registry = new DeviceRegistry();
  if (raw && raw.length > 0) {
    for (const entry of parseDevicesJson(raw)) {
      const connection = new HttpDeviceConnection({
        url: entry.url,
        token: entry.token,
        deviceId: entry.id,
      });
      registry.register({
        info: {
          id: entry.id,
          name: entry.name ?? entry.id,
          platform: entry.platform ?? "linux",
          tools: ["read", "bash", "edit", "write"],
          ownerId: entry.ownerId,
        },
        connection,
      });
    }
    return registry;
  }
  return seedRegistry(env.sub ?? "stub-user");
}

export function createWorkerApp(env: WorkerEnv = {}) {
  const app = new Hono();
  const registry = registryFromEnv(env);
  const mcpHandler = createMcpHandler(() => createMcpServer(registry), {
    legacy: "reject",
  });
  const stub = stubAuthEnabled(env);
  app.get("/health", (c) => c.json({ ok: true, runtime: "workers" }));
  app.post("/mcp", async (c) => {
    if (!stub) return c.json({ error: "authentication required" }, 401);
    const sub = resolveSub(c.req.raw);
    if (!sub) return c.json({ error: "x-sub header required in AUTH_STUB mode" }, 401);
    return mcpHandler.fetch(c.req.raw, { authInfo: authInfoForSub(sub) });
  });
  return app;
}

let cachedApp: ReturnType<typeof createWorkerApp> | undefined;
let cachedKey: string | undefined;

export default {
  fetch: (req: Request, env?: WorkerEnv) => {
    const key = `${env?.DEVICES_JSON ?? ""}\0${env?.AUTH_STUB ?? ""}`;
    if (cachedKey !== key) {
      cachedApp = createWorkerApp(env);
      cachedKey = key;
    }
    const app = cachedApp ??= createWorkerApp(env);
    return app.fetch(req);
  },
  PROTOCOL: PROTO,
};
