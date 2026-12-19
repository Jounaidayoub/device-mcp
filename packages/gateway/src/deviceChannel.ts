import { DurableObject } from "cloudflare:workers";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DeviceIdentityMismatchError,
  DeviceOfflineError,
  InvalidWireError,
  ToolExecutionError,
  parseProtocolMessage,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  ToolCallInput,
  ToolCallResult,
} from "@device-mcp/core";
import {
  DEFAULT_SOCKET_STALE_THRESHOLD_MS,
  readGatewayConfig,
  type Env,
} from "./env";

interface Attachment {
  deviceId: string;
  connectionId: string;
  acceptedAt: number;
}

interface Pending {
  resolve: (result: ToolCallResult) => void;
  reject: (error: Error) => void;
}

const DEFAULT_STALE_THRESHOLD_MS = DEFAULT_SOCKET_STALE_THRESHOLD_MS;

export interface SocketLike {
  readonly readyState: number;
  deserializeAttachment(): unknown;
}

export function selectActiveSocket<T extends SocketLike>(
  sockets: readonly T[],
  getAutoResponseTimestamp: (ws: T) => Date | null,
  now = Date.now(),
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS,
): T | undefined {
  let newest: T | undefined;
  let newestAcceptedAt = -1;
  for (const ws of sockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    const attachment = ws.deserializeAttachment() as Attachment | null;
    const acceptedAt = attachment?.acceptedAt ?? 0;
    const lastSeen = getAutoResponseTimestamp(ws)?.getTime() ?? acceptedAt;
    if (now - lastSeen > staleThresholdMs) continue;
    if (acceptedAt >= newestAcceptedAt) {
      newest = ws;
      newestAcceptedAt = acceptedAt;
    }
  }
  return newest;
}

export class DeviceChannel extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  private lastAcceptedAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  private deviceId() {
    return this.ctx.id.name ?? "";
  }

  private activeSocket() {
    const config = readGatewayConfig(this.env);
    return selectActiveSocket(
      this.ctx.getWebSockets(),
      (ws) => this.ctx.getWebSocketAutoResponseTimestamp(ws),
      Date.now(),
      config.socketStaleThresholdMs,
    );
  }

  private failPending(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private async dropDevice() {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    await this.ctx.storage.delete("deviceInfo");
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 400 });
    }
    for (const existing of this.ctx.getWebSockets()) {
      try {
        existing.close(DEVICE_REPLACED_CLOSE_CODE, "replaced");
      } catch {}
    }
    this.failPending(new DeviceOfflineError(this.deviceId()));
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const acceptedAt = Math.max(Date.now(), this.lastAcceptedAt + 1);
    this.lastAcceptedAt = acceptedAt;
    server.serializeAttachment({
      deviceId: this.deviceId(),
      connectionId: crypto.randomUUID(),
      acceptedAt,
    } satisfies Attachment);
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
        if (this.activeSocket() !== ws) {
          ws.close(DEVICE_REPLACED_CLOSE_CODE, "replaced");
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
    try {
      ws.close();
    } catch {}
    if (!this.activeSocket()) await this.dropDevice();
  }

  async webSocketError(ws: WebSocket) {
    try {
      ws.close();
    } catch {}
    if (!this.activeSocket()) await this.dropDevice();
  }

  async describe(): Promise<DeviceInfo | null> {
    if (!this.activeSocket()) return null;
    const info = await this.ctx.storage.get<DeviceInfo>("deviceInfo");
    if (!info || info.id !== this.deviceId()) return null;
    return info;
  }

  async callTool(
    input: ToolCallInput,
    timeoutMs?: number,
  ): Promise<ToolCallResult> {
    const effectiveTimeoutMs =
      timeoutMs ?? readGatewayConfig(this.env).deviceCallTimeoutMs;
    const ws = this.activeSocket();
    if (!ws) {
      throw new DeviceOfflineError(this.deviceId());
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = new Promise<ToolCallResult>((resolve, reject) => {
      this.pending.set(input.id, { resolve, reject });
      timer = setTimeout(() => {
        if (this.pending.delete(input.id)) {
          reject(
            new ToolExecutionError(
              input.id,
              input.name,
              new Error(`tool call timed out after ${effectiveTimeoutMs}ms`),
            ),
          );
        }
      }, effectiveTimeoutMs);
    });
    try {
      try {
        ws.send(JSON.stringify({ type: "call", call: input }));
      } catch {
        this.pending.delete(input.id);
        throw new DeviceOfflineError(this.deviceId());
      }
      return await result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async cancelCall(id: string): Promise<void> {
    const ws = this.activeSocket();
    if (ws) {
      try {
        ws.send(JSON.stringify({ type: "cancel", id }));
      } catch {}
    }
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      pending.reject(new Error(`Tool call cancelled: ${id}`));
    }
  }

  async revoke(): Promise<void> {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4001, "device revoked");
      } catch {}
    }
    await this.ctx.storage.delete("deviceInfo");
  }
}
