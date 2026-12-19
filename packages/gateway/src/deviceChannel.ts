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
import type { Env } from "./env";

interface Attachment {
  deviceId: string;
  connectionId: string;
  acceptedAt: number;
}

interface Pending {
  resolve: (result: ToolCallResult) => void;
  reject: (error: Error) => void;
}

const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const DEFAULT_STALE_THRESHOLD_MS = 75_000;
const DEVICE_INFO_KEY = "deviceInfo";
const TOOLS_REVISION_KEY = "toolsRevision";
const TOOLS_CHANGED_REVISION_KEY = "toolsChangedRevision";
const TOOLS_CHANGED_AT_KEY = "toolsChangedAt";
const TOOLS_ACK_REVISION_KEY = "toolsAcknowledgedRevision";
const DEVICE_STATE_KEYS = [
  DEVICE_INFO_KEY,
  TOOLS_REVISION_KEY,
  TOOLS_CHANGED_REVISION_KEY,
  TOOLS_CHANGED_AT_KEY,
  TOOLS_ACK_REVISION_KEY,
];

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = sortValue(record[key]);
    }
    return out;
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function closeReason(message: string): string {
  const bytes = new TextEncoder().encode(message);
  if (bytes.length <= 123) return message;
  let end = 123;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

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
    return selectActiveSocket(this.ctx.getWebSockets(), (ws) =>
      this.ctx.getWebSocketAutoResponseTimestamp(ws),
    );
  }

  private failPending(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private async dropDevice() {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    await this.ctx.storage.delete(DEVICE_STATE_KEYS);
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
    await this.ctx.storage.delete(DEVICE_STATE_KEYS);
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
      ws.close(
        1008,
        closeReason(error instanceof Error ? error.message : "invalid wire"),
      );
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
            closeReason(
              new DeviceIdentityMismatchError(expected, parsed.info.id).message,
            ),
          );
          return;
        }
        await this.ctx.storage.put(DEVICE_INFO_KEY, parsed.info);
        await this.ctx.storage.delete([
          TOOLS_REVISION_KEY,
          TOOLS_CHANGED_REVISION_KEY,
          TOOLS_CHANGED_AT_KEY,
          TOOLS_ACK_REVISION_KEY,
        ]);
        return;
      }
      case "tools": {
        if (this.activeSocket() !== ws) {
          ws.close(DEVICE_REPLACED_CLOSE_CODE, "replaced");
          return;
        }
        if (!attachment || attachment.deviceId !== this.deviceId()) {
          ws.close(
            1008,
            closeReason(
              new DeviceIdentityMismatchError(
                this.deviceId(),
                attachment?.deviceId ?? "",
              ).message,
            ),
          );
          return;
        }
        const info = await this.ctx.storage.get<DeviceInfo>(DEVICE_INFO_KEY);
        if (!info || info.id !== this.deviceId()) {
          ws.close(
            1008,
            new InvalidWireError("unexpected tools before hello").message,
          );
          return;
        }
        const storedRevision = await this.ctx.storage.get<number>(
          TOOLS_REVISION_KEY,
        );
        if (storedRevision !== undefined && parsed.revision <= storedRevision) {
          return;
        }
        const changed =
          stableStringify(info.tools) !== stableStringify(parsed.tools);
        const updated: DeviceInfo = { ...info, tools: parsed.tools };
        const batch: Record<string, unknown> = {
          [DEVICE_INFO_KEY]: updated,
          [TOOLS_REVISION_KEY]: parsed.revision,
        };
        if (changed) {
          batch[TOOLS_CHANGED_REVISION_KEY] = parsed.revision;
          batch[TOOLS_CHANGED_AT_KEY] = Date.now();
        }
        await this.ctx.storage.put(batch);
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
    const info = await this.ctx.storage.get<DeviceInfo>(DEVICE_INFO_KEY);
    if (!info || info.id !== this.deviceId()) return null;
    return info;
  }

  async describeWithCatalogChange(): Promise<{
    info: DeviceInfo;
    change: { revision: number } | null;
  } | null> {
    if (!this.activeSocket()) return null;
    const values = await this.ctx.storage.get([
      DEVICE_INFO_KEY,
      TOOLS_CHANGED_REVISION_KEY,
      TOOLS_ACK_REVISION_KEY,
    ]);
    const info = values.get(DEVICE_INFO_KEY) as DeviceInfo | undefined;
    if (!info || info.id !== this.deviceId()) return null;
    const changedRevision = values.get(TOOLS_CHANGED_REVISION_KEY) as
      | number
      | undefined;
    const acknowledged =
      (values.get(TOOLS_ACK_REVISION_KEY) as number | undefined) ?? -1;
    return {
      info,
      change:
        changedRevision !== undefined && changedRevision > acknowledged
          ? { revision: changedRevision }
          : null,
    };
  }

  async pendingCatalogChange(): Promise<{ revision: number } | null> {
    if (!this.activeSocket()) return null;
    const values = await this.ctx.storage.get([
      DEVICE_INFO_KEY,
      TOOLS_CHANGED_REVISION_KEY,
      TOOLS_ACK_REVISION_KEY,
    ]);
    const info = values.get(DEVICE_INFO_KEY) as DeviceInfo | undefined;
    if (!info || info.id !== this.deviceId()) return null;
    const changedRevision = values.get(TOOLS_CHANGED_REVISION_KEY) as
      | number
      | undefined;
    if (changedRevision === undefined) return null;
    const acknowledged =
      (values.get(TOOLS_ACK_REVISION_KEY) as number | undefined) ?? -1;
    if (changedRevision <= acknowledged) return null;
    return { revision: changedRevision };
  }

  async acknowledgeCatalogChange(revision: number): Promise<void> {
    if (!Number.isInteger(revision) || revision < 0) return;
    const acknowledged =
      (await this.ctx.storage.get<number>(TOOLS_ACK_REVISION_KEY)) ?? -1;
    if (revision <= acknowledged) return;
    await this.ctx.storage.put(TOOLS_ACK_REVISION_KEY, revision);
  }

  async callTool(
    input: ToolCallInput,
    timeoutMs = DEFAULT_CALL_TIMEOUT_MS,
  ): Promise<ToolCallResult> {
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
              new Error(`tool call timed out after ${timeoutMs}ms`),
            ),
          );
        }
      }, timeoutMs);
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
    await this.ctx.storage.delete(DEVICE_STATE_KEYS);
  }
}
