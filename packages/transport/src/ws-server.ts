import type { IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { handleDeviceMessage, parseWsMessage, sendJson, tokenMatches, type HostLike } from "./dispatch.js";

export interface DeviceWsServerOptions {
  host?: string;
  port?: number;
  token?: string;
}

export interface DeviceWsServer {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

export async function startDeviceWsServer(
  host: HostLike,
  options: DeviceWsServerOptions = {},
): Promise<DeviceWsServer> {
  const resolvedHost = options.host ?? "127.0.0.1";
  const resolvedPort = options.port ?? 0;
  const server = new WebSocketServer({
    host: resolvedHost,
    port: resolvedPort,
    verifyClient: (info, cb) => {
      const req = info.req as IncomingMessage & { headers: Record<string, string | string[] | undefined> };
      if (tokenMatches(req, options.token)) cb(true);
      else cb(false, 401, "unauthorized");
    },
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : resolvedPort;

  server.on("connection", (ws: WebSocket) => {
    const controllers = new Map<string, AbortController>();
    void host.describe().then((info) => sendJson(ws, { type: "hello", info }));
    ws.on("message", (data) => {
      let message;
      try {
        message = parseWsMessage(data);
      } catch {
        return;
      }
      void handleDeviceMessage(host, message, (value) => sendJson(ws, value), controllers);
    });
    ws.on("close", () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    });
  });

  return {
    url: `ws://${resolvedHost}:${port}`,
    host: resolvedHost,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of server.clients) client.close();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
