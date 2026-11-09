import { DurableObject } from "cloudflare:workers";
import {
  DeviceIdentityMismatchError,
  DeviceOfflineError,
  InvalidWireError,
  parseProtocolMessage,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  ToolCallInput,
  ToolCallResult,
} from "@device-mcp/core";
import type { Env } from "./env";

interface Attachment {
  deviceId: string;
  connectionId: string;
}

interface Pending {
  resolve: (result: ToolCallResult) => void;
  reject: (error: Error) => void;
}

export class DeviceChannel extends DurableObject<Env> {
  private pending = new Map<string, Pending>();

  private deviceId() {
    return this.ctx.id.name ?? "";
  }

  private socket() {
    const sockets = this.ctx.getWebSockets();
    return sockets[sockets.length - 1] as WebSocket | undefined;
  }

  private failPending(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private async isCurrent(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    const current = await this.ctx.storage.get<string>("connectionId");
    return attachment?.connectionId === current;
  }

  private async dropDevice() {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    await this.ctx.storage.delete("deviceInfo");
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 400 });
    }
    for (const existing of this.ctx.getWebSockets())
      existing.close(4009, "replaced");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const connectionId = crypto.randomUUID();
    server.serializeAttachment({
      deviceId: this.deviceId(),
      connectionId,
    } satisfies Attachment);
    await this.ctx.storage.put("connectionId", connectionId);
    await this.ctx.storage.delete("deviceInfo");
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    const expected = attachment?.deviceId ?? this.deviceId();
    let parsed: ReturnType<typeof parseProtocolMessage>;
    try {
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      parsed = parseProtocolMessage(JSON.parse(text));
    } catch (error) {
      ws.close(1008, error instanceof Error ? error.message : "invalid wire");
      return;
    }
    switch (parsed.type) {
      case "hello": {
        if (!(await this.isCurrent(ws))) {
          ws.close(4009, "replaced");
          return;
        }
        if (parsed.info.id !== expected) {
          ws.close(
            1008,
            new DeviceIdentityMismatchError(expected, parsed.info.id).message,
          );
          return;
        }
        await this.ctx.storage.put("deviceInfo", parsed.info);
        return;
      }
      case "result": {
        const pending = this.pending.get(parsed.id);
        if (pending) {
          this.pending.delete(parsed.id);
          pending.resolve(parsed.result);
        }
        return;
      }
      case "cancel":
        return;
      case "call":
        ws.close(
          1008,
          new InvalidWireError(`unexpected ${parsed.type} from device`).message,
        );
        return;
    }
  }

  async webSocketClose(ws: WebSocket) {
    ws.close();
    if (await this.isCurrent(ws)) await this.dropDevice();
  }

  async webSocketError(ws: WebSocket) {
    ws.close();
    if (await this.isCurrent(ws)) await this.dropDevice();
  }

  async describe(): Promise<DeviceInfo | null> {
    const info = await this.ctx.storage.get<DeviceInfo>("deviceInfo");
    if (!info || info.id !== this.deviceId() || !this.socket()) return null;
    return info;
  }

  async callTool(input: ToolCallInput): Promise<ToolCallResult> {
    const ws = this.socket();
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new DeviceOfflineError(this.deviceId());
    }
    const result = new Promise<ToolCallResult>((resolve, reject) => {
      this.pending.set(input.id, { resolve, reject });
    });
    ws.send(JSON.stringify({ type: "call", call: input }));
    return result;
  }

  async cancelCall(id: string): Promise<void> {
    const ws = this.socket();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "cancel", id }));
    }
  }

  async revoke(): Promise<void> {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    for (const ws of this.ctx.getWebSockets()) ws.close(4001, "device revoked");
    await this.ctx.storage.delete("deviceInfo");
    await this.ctx.storage.delete("connectionId");
  }
}
