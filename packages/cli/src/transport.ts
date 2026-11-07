import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { parseProtocolMessage, type ProtocolMessage } from "@device-mcp/core";
import type { DeviceHost } from "@device-mcp/host";

export async function runHttpTransport(host: DeviceHost, port: number): Promise<void> {
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (request.method === "GET" && request.url === "/describe") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(await host.describe()));
      return;
    }
    if (request.method === "POST" && request.url === "/call") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { call?: unknown };
        const message = parseProtocolMessage({ type: "call", call: body.call });
        if (message.type !== "call") throw new Error("expected call");
        const result = await host.execute(message.call);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "result", id: message.call.id, result }));
      } catch (cause) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: cause instanceof Error ? cause.message : String(cause) }));
      }
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  console.log(`device-mcp http transport on http://127.0.0.1:${port}  POST /call  GET /describe  GET /health`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

export async function runWsTransport(host: DeviceHost, gatewayUrl: string, credential: string): Promise<void> {
  const base = gatewayUrl.replace(/^http/, "ws");
  const url = `${base.replace(/\/$/, "")}/ws?credential=${encodeURIComponent(credential)}`;
  let delay = 1000;
  for (;;) {
    try {
      await connectOnce(host, url);
    } catch (cause) {
      console.error(`device-mcp ws disconnected: ${cause instanceof Error ? cause.message : String(cause)} — retry in ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 30000);
    }
  }
}

async function connectOnce(host: DeviceHost, url: string): Promise<void> {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("websocket error")), { once: true });
  });
  console.log(`device-mcp ws connected to ${url.split("?")[0]}`);
  socket.send(JSON.stringify({ type: "hello", info: host.info }));
  const pending = new Map<string, AbortController>();
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("close", () => reject(new Error("websocket closed")));
    socket.addEventListener("message", (event) => {
      void (async () => {
        let message: ProtocolMessage;
        try {
          message = parseProtocolMessage(JSON.parse(String(event.data)));
        } catch {
          return;
        }
        if (message.type === "call") {
          const controller = new AbortController();
          pending.set(message.call.id, controller);
          try {
            const result = await host.execute(message.call, controller.signal);
            socket.send(JSON.stringify({ type: "result", id: message.call.id, result }));
          } catch (cause) {
            socket.send(JSON.stringify({ type: "result", id: message.call.id, result: { content: [{ type: "text", text: cause instanceof Error ? cause.message : String(cause) }], isError: true } }));
          } finally {
            pending.delete(message.call.id);
          }
          return;
        }
        if (message.type === "cancel") pending.get(message.id)?.abort();
      })();
    });
    const stop = () => {
      for (const controller of pending.values()) controller.abort();
      socket.close();
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

export function pairingLink(pairingUrl: string, token: string): string {
  return `${pairingUrl.replace(/\/$/, "")}/pair?token=${encodeURIComponent(token)}&device=${encodeURIComponent(randomUUID())}`;
}
