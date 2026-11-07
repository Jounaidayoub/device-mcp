import type { IncomingMessage, Server } from "node:http";
import {
  assertHelloIdentity,
  DeviceOfflineError,
  parseToolCallInput,
  parseToolCallResult,
  type DeviceConnection,
  type DeviceInfo,
  type ToolCallInput,
  type ToolCallResult,
} from "@device-mcp/core";
import { WebSocketServer, type WebSocket } from "ws";
import { parseWsMessage, sendJson, tokenMatches } from "./dispatch.js";

export interface WsGatewayServerOptions {
  host?: string;
  port?: number;
  token?: string;
  timeoutMs?: number;
  httpServer?: Server;
  path?: string;
  onHello?: (info: DeviceInfo) => void;
}

interface Session {
  ws: WebSocket;
  info: DeviceInfo;
  pending: Map<string, { resolve: (r: ToolCallResult) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>;
}

export interface WsGatewayServer {
  url: string;
  host: string;
  port: number;
  has(deviceId: string): boolean;
  connectionFor(deviceId: string): DeviceConnection;
  close(): Promise<void>;
}

export async function startWsGatewayServer(
  options: WsGatewayServerOptions = {},
): Promise<WsGatewayServer> {
  const resolvedHost = options.host ?? "127.0.0.1";
  const resolvedPort = options.port ?? 0;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const sessions = new Map<string, Session>();
  const attached = options.httpServer !== undefined;
  const server = attached
    ? new WebSocketServer({
        server: options.httpServer,
        path: options.path ?? "/ws",
        verifyClient: (info, cb) => {
          const req = info.req as IncomingMessage & { headers: Record<string, string | string[] | undefined> };
          if (tokenMatches(req, options.token)) cb(true);
          else cb(false, 401, "unauthorized");
        },
      })
    : new WebSocketServer({
        host: resolvedHost,
        port: resolvedPort,
        verifyClient: (info, cb) => {
          const req = info.req as IncomingMessage & { headers: Record<string, string | string[] | undefined> };
          if (tokenMatches(req, options.token)) cb(true);
          else cb(false, 401, "unauthorized");
        },
      });
  if (!attached) {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  }
  const address = attached
    ? options.httpServer!.address()
    : server.address();
  const port = typeof address === "object" && address !== null ? address.port : resolvedPort;

  server.on("connection", (ws: WebSocket) => {
    let session: Session | null = null;
    ws.on("message", (data) => {
      let message;
      try {
        message = parseWsMessage(data);
      } catch {
        ws.close();
        return;
      }
      if (message.type === "hello") {
        if (session) return;
        try {
          assertHelloIdentity(message, message.info.id);
        } catch {
          ws.close();
          return;
        }
        const existing = sessions.get(message.info.id);
        if (existing && existing.ws !== ws) existing.ws.close();
        session = { ws, info: message.info, pending: new Map() };
        sessions.set(message.info.id, session);
        options.onHello?.(message.info);
        return;
      }
      if (!session) {
        ws.close();
        return;
      }
      if (message.type === "result") {
        const pending = session.pending.get(message.id);
        if (!pending) return;
        session.pending.delete(message.id);
        clearTimeout(pending.timer);
        try {
          pending.resolve(parseToolCallResult(message.result));
        } catch (cause) {
          pending.reject(cause);
        }
      }
    });
    ws.on("close", () => {
      if (!session) return;
      if (sessions.get(session.info.id) === session) sessions.delete(session.info.id);
      for (const pending of session.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new DeviceOfflineError(session.info.id));
      }
      session.pending.clear();
    });
  });

  function connectionFor(deviceId: string): DeviceConnection {
    return {
      async describe(): Promise<DeviceInfo> {
        const session = sessions.get(deviceId);
        if (!session) throw new DeviceOfflineError(deviceId);
        return session.info;
      },
      async call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult> {
        const parsed = parseToolCallInput(input);
        const session = sessions.get(deviceId);
        if (!session || session.ws.readyState !== 1) throw new DeviceOfflineError(deviceId);
        const result = new Promise<ToolCallResult>((resolve, reject) => {
          const timer = setTimeout(() => {
            session.pending.delete(parsed.id);
            reject(new DeviceOfflineError(deviceId));
          }, timeoutMs);
          session.pending.set(parsed.id, { resolve, reject, timer });
          signal?.addEventListener("abort", () => {
            const pending = session.pending.get(parsed.id);
            if (!pending) return;
            session.pending.delete(parsed.id);
            clearTimeout(pending.timer);
            sendJson(session.ws, { type: "cancel", id: parsed.id });
            pending.reject(new DeviceOfflineError(deviceId));
          }, { once: true });
        });
        sendJson(session.ws, { type: "call", call: parsed });
        return result;
      },
      cancel(id: string): void {
        const session = sessions.get(deviceId);
        if (session && session.ws.readyState === 1) sendJson(session.ws, { type: "cancel", id });
        const pending = session?.pending.get(id);
        if (pending && session) {
          session.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(new DeviceOfflineError(deviceId));
        }
      },
    };
  }

  return {
    url: attached
      ? `ws://${resolvedHost}:${port}${options.path ?? "/ws"}`
      : `ws://${resolvedHost}:${port}`,
    host: resolvedHost,
    port,
    has: (deviceId) => sessions.has(deviceId),
    connectionFor,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of server.clients) client.close();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
