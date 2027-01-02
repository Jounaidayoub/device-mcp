import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DEVICE_REVOKED_CLOSE_CODE,
  DeviceIdentityMismatchError,
  DeviceOfflineError,
  InvalidWireError,
  ToolExecutionError,
  deviceInfoSchema,
  parseProtocolMessage,
  parseToolCallInput,
} from "@device-mcp/core";
import type {
  DeviceInfo,
  ToolCallInput,
  ToolCallResult,
} from "@device-mcp/core";
import type { GatewayActivity } from "./activity/events";
import { activityHistoryEnabled } from "./activity/config";
import { createGatewayActivity } from "./activity/observe";
import { findDeviceOwnerById } from "./devices";
import {
  DEFAULT_SOCKET_STALE_THRESHOLD_MS,
  readGatewayConfig,
  type Env,
} from "./env";

const attachmentSchema = z.object({
  deviceId: z.string().min(1),
  connectionId: z.uuid(),
  acceptedAt: z.number().nonnegative().optional(),
});

type Attachment = z.infer<typeof attachmentSchema>;

interface Pending {
  resolve: (result: ToolCallResult) => void;
  reject: (error: Error) => void;
}

const connectionRecordSchema = z.object({
  connectionId: z.string(),
  catalogSignature: z.string(),
  connected: z.boolean(),
});
type ConnectionRecord = z.infer<typeof connectionRecordSchema>;
const noticeSchema = z.string();

type LifecycleType =
  | "device.connected"
  | "device.disconnected"
  | "device.catalog_changed";

interface LifecycleFields {
  deviceId: string;
  deviceName?: string;
  platform?: string;
  connectionId?: string;
  toolCount?: number;
}

const DEFAULT_STALE_THRESHOLD_MS = DEFAULT_SOCKET_STALE_THRESHOLD_MS;
const DEVICE_INFO_KEY = "deviceInfo";
const CATALOG_NOTICE_KEY = "catalogNotice";
const CONNECTION_KEY = "connection";

function closeReason(message: string): string {
  const bytes = new TextEncoder().encode(message);
  if (bytes.length <= 123) return message;
  let end = 123;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

async function catalogSignature(info: DeviceInfo): Promise<string> {
  const data = new TextEncoder().encode(
    JSON.stringify({
      tools: info.tools,
      mcpServers: info.mcpServers ?? [],
      skills: info.skills ?? [],
    }),
  );
  const hash = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(hash).toHex();
}

export type DeviceCallReply =
  | { result: ToolCallResult }
  | { outcome: "disconnected" | "timed_out"; message: string };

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
    const attachment = attachmentSchema.safeParse(ws.deserializeAttachment());
    if (!attachment.success) continue;
    const acceptedAt = attachment.data.acceptedAt ?? 0;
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

  private activity(): GatewayActivity {
    return createGatewayActivity(this.env, (task) => this.ctx.waitUntil(task));
  }

  private publishLifecycle(
    type: LifecycleType,
    fields: LifecycleFields,
  ): void {
    const at = Date.now();
    const activity = this.activity();
    if (!activityHistoryEnabled(this.env)) {
      activity.publish({ type, ownerId: "", at, ...fields });
      return;
    }
    this.ctx.waitUntil(
      findDeviceOwnerById(this.env, this.deviceId())
        .catch(() => null)
        .then((owner) => activity.publish({
          type, ownerId: owner?.ownerId ?? "", at, ...fields,
        }))
        .catch(() => {}),
    );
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

  private async storedDeviceInfo(): Promise<DeviceInfo | undefined> {
    return this.parseStoredDeviceInfo(await this.ctx.storage.get(DEVICE_INFO_KEY));
  }

  private parseStoredDeviceInfo(value: unknown): DeviceInfo | undefined {
    if (value === undefined) return undefined;
    const parsed = deviceInfoSchema.safeParse(value);
    return parsed.success && parsed.data.id === this.deviceId() ? parsed.data : undefined;
  }

  private async markDisconnected(): Promise<void> {
    const previous = await this.ctx.storage.transaction(async (transaction) => {
      const current = connectionRecordSchema.safeParse(await transaction.get(CONNECTION_KEY)).data;
      if (!current?.connected) return;
      await transaction.put(CONNECTION_KEY, { ...current, connected: false });
      return current;
    });
    if (!previous) return;
    const info = await this.storedDeviceInfo();
    this.publishLifecycle("device.disconnected", {
      deviceId: this.deviceId(),
      deviceName: info?.name,
      platform: info?.platform,
      connectionId: previous.connectionId,
    });
  }

  private async dropDevice() {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    await this.markDisconnected().catch(() => {});
    await this.ctx.storage.delete([DEVICE_INFO_KEY, CATALOG_NOTICE_KEY]);
  }

  private async observeConnect(
    ws: WebSocket,
    info: DeviceInfo,
    attachment: Attachment | null,
  ): Promise<void> {
    const deviceId = this.deviceId();
    const connectionId = attachment?.connectionId ?? "";
    const signature = await catalogSignature(info);
    if (this.activeSocket() !== ws) return;
    const previous = connectionRecordSchema.safeParse(await this.ctx.storage.get(CONNECTION_KEY)).data;
    const isNewConnection = !previous || previous.connectionId !== connectionId;
    const catalogChanged = !!previous && previous.catalogSignature !== signature;
    await this.ctx.storage.put(CONNECTION_KEY, {
      connectionId,
      catalogSignature: signature,
      connected: true,
    } satisfies ConnectionRecord);
    const fields = { deviceId, deviceName: info.name, platform: info.platform };
    if (isNewConnection) {
      this.publishLifecycle(
        "device.connected",
        { ...fields, connectionId },
      );
    }
    if (catalogChanged) {
      this.publishLifecycle(
        "device.catalog_changed",
        { ...fields, toolCount: info.tools.length },
      );
    }
  }

  private async observeCatalogChange(ws: WebSocket, info: DeviceInfo): Promise<void> {
    const deviceId = this.deviceId();
    const signature = await catalogSignature(info);
    if (this.activeSocket() !== ws) return;
    const previous = connectionRecordSchema.safeParse(await this.ctx.storage.get(CONNECTION_KEY)).data;
    const changed = !!previous && previous.catalogSignature !== signature;
    if (previous) {
      await this.ctx.storage.put(CONNECTION_KEY, {
        ...previous,
        catalogSignature: signature,
      });
    }
    if (changed) {
      this.publishLifecycle("device.catalog_changed", {
        deviceId,
        deviceName: info.name,
        platform: info.platform,
        toolCount: info.tools.length,
      });
    }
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
    await this.markDisconnected().catch(() => {});
    await this.ctx.storage.delete([DEVICE_INFO_KEY, CATALOG_NOTICE_KEY]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const attachment = attachmentSchema.safeParse(ws.deserializeAttachment());
    if (!attachment.success || attachment.data.deviceId !== this.deviceId()) {
      ws.close(1008, "invalid connection attachment");
      return;
    }
    const expected = attachment.data.deviceId;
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
        await this.ctx.storage.delete(CATALOG_NOTICE_KEY);
        await this.observeConnect(ws, parsed.info, attachment.data).catch(() => {});
        return;
      }
      case "hostChanged": {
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
        const current = await this.storedDeviceInfo();
        if (!current || current.id !== parsed.info.id) {
          ws.close(
            1008,
            closeReason(
              new InvalidWireError("unexpected hostChanged before hello").message,
            ),
          );
          return;
        }
        await this.ctx.storage.put({
          [DEVICE_INFO_KEY]: parsed.info,
          [CATALOG_NOTICE_KEY]: crypto.randomUUID(),
        });
        await this.observeCatalogChange(ws, parsed.info).catch(() => {});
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
          closeReason(
            new InvalidWireError(`unexpected ${parsed.type} from device`).message,
          ),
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
    const info = await this.storedDeviceInfo();
    return info ?? null;
  }

  async snapshot(): Promise<{
    info: DeviceInfo;
    notice: string | null;
  } | null> {
    if (!this.activeSocket()) return null;
    const values = await this.ctx.storage.get([
      DEVICE_INFO_KEY,
      CATALOG_NOTICE_KEY,
    ]);
    const info = this.parseStoredDeviceInfo(values.get(DEVICE_INFO_KEY));
    if (!info) return null;
    return {
      info,
      notice: noticeSchema.safeParse(values.get(CATALOG_NOTICE_KEY)).data ?? null,
    };
  }

  async clearNotice(token: string): Promise<void> {
    if (!token) return;
    await this.ctx.storage.transaction(async (transaction) => {
      if ((await transaction.get<string>(CATALOG_NOTICE_KEY)) === token) {
        await transaction.delete(CATALOG_NOTICE_KEY);
      }
    });
  }

  async markCatalogChanged(): Promise<void> {
    if (!this.activeSocket()) return;
    const info = await this.storedDeviceInfo();
    if (!info) return;
    await this.ctx.storage.put(CATALOG_NOTICE_KEY, crypto.randomUUID());
  }

  async callTool(
    input: ToolCallInput,
    timeoutMs?: number,
  ): Promise<ToolCallResult> {
    input = parseToolCallInput(input);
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

  async callToolOutcome(
    input: ToolCallInput,
    timeoutMs?: number,
  ): Promise<DeviceCallReply> {
    try {
      return { result: await this.callTool(input, timeoutMs) };
    } catch (error) {
      if (error instanceof DeviceOfflineError) {
        return { outcome: "disconnected", message: error.message };
      }
      if (error instanceof ToolExecutionError) {
        return { outcome: "timed_out", message: error.message };
      }
      throw error;
    }
  }

  async revoke(): Promise<void> {
    this.failPending(new DeviceOfflineError(this.deviceId()));
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(DEVICE_REVOKED_CLOSE_CODE, "device revoked");
      } catch {}
    }
    await this.markDisconnected().catch(() => {});
    await this.ctx.storage.delete([DEVICE_INFO_KEY, CATALOG_NOTICE_KEY]);
  }
}
