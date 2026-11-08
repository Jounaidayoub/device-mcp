import { serve, type ServerType } from "@hono/node-server";
import {
  errorResult,
  parseToolCallInput,
} from "@device-mcp/core";
import { Hono } from "hono";
import { runCall, tokenMatches, type HostLike } from "./dispatch.js";

export interface DeviceHttpServerOptions {
  host?: string;
  port?: number;
  token?: string;
}

export interface DeviceHttpServer {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

export function httpServerOptionsFromEnv(
  env: Record<string, string | undefined> = process.env,
): { host: string; port: number } {
  return {
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 7331),
  };
}

export function createDeviceHttpApp(host: HostLike, token?: string) {
  const app = new Hono();
  const controllers = new Map<string, AbortController>();

  app.use("*", async (c, next) => {
    const authorization = c.req.header("authorization") ?? "";
    const url = c.req.url;
    const req = {
      headers: { authorization },
      url,
    };
    if (!tokenMatches(req, token)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/info", async (c) => c.json(await host.describe()));

  app.post("/tools/:name", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid json" }, 400);
    }
    let input;
    try {
      input = parseToolCallInput(body);
    } catch (cause) {
      return c.json({ error: cause instanceof Error ? cause.message : String(cause) }, 400);
    }
    if (input.name !== c.req.param("name")) {
      return c.json({ error: "tool name mismatch" }, 400);
    }
    const controller = new AbortController();
    controllers.set(input.id, controller);
    try {
      const result = await runCall(host, input, controller.signal);
      return c.json(result);
    } finally {
      controllers.delete(input.id);
    }
  });

  app.post("/cancel", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    if (typeof body.id === "string") controllers.get(body.id)?.abort();
    return c.json({ ok: true });
  });

  app.onError((error, c) => c.json(errorResult(error.message), 200));

  return app;
}

export async function startDeviceHttpServer(
  host: HostLike,
  options: DeviceHttpServerOptions = {},
): Promise<DeviceHttpServer> {
  const resolvedHost = options.host ?? "127.0.0.1";
  const resolvedPort = options.port ?? 7331;
  const app = createDeviceHttpApp(host, options.token);
  const server = await new Promise<ServerType>((resolve) => {
    const created = serve({ fetch: app.fetch, port: resolvedPort, hostname: resolvedHost }, () => resolve(created));
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : resolvedPort;
  return {
    url: `http://${resolvedHost}:${port}`,
    host: resolvedHost,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
