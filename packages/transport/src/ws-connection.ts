import {
  DeviceOfflineError,
  parseDeviceInfo,
  parseToolCallInput,
  parseToolCallResult,
  type DeviceConnection,
  type DeviceInfo,
  type ToolCallInput,
  type ToolCallResult,
} from "@device-mcp/core";
import { WebSocket } from "ws";
import { parseWsMessage, sendJson } from "./dispatch.js";

export interface WsDeviceConnectionOptions {
  url: string;
  token?: string;
  deviceId?: string;
  timeoutMs?: number;
}

interface Pending {
  resolve: (result: ToolCallResult) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class WsDeviceConnection implements DeviceConnection {
  private readonly url: string;
  private readonly token?: string;
  private readonly deviceId: string;
  private readonly timeoutMs: number;
  private ws: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private info: DeviceInfo | null = null;
  private infoWaiters: Array<(info: DeviceInfo) => void> = [];
  private readonly pending = new Map<string, Pending>();

  constructor(options: WsDeviceConnectionOptions) {
    this.url = options.url;
    this.token = options.token;
    this.deviceId = options.deviceId ?? "unknown";
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private failAll(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new DeviceOfflineError(this.deviceId));
    }
    this.pending.clear();
  }

  private ensureConnected(): Promise<void> {
    if (this.ws && this.ws.readyState === 1) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url, {
        headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
      });
      this.ws = ws;
      ws.on("open", () => {
        this.connecting = null;
        resolve();
      });
      ws.on("message", (data) => {
        let message;
        try {
          message = parseWsMessage(data);
        } catch {
          return;
        }
        if (message.type === "hello") {
          this.info = parseDeviceInfo(message.info);
          for (const waiter of this.infoWaiters) waiter(this.info);
          this.infoWaiters = [];
          return;
        }
        if (message.type === "result") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          try {
            pending.resolve(parseToolCallResult(message.result));
          } catch (cause) {
            pending.reject(cause);
          }
        }
      });
      ws.on("error", () => {
        this.connecting = null;
        reject(new DeviceOfflineError(this.deviceId));
      });
      ws.on("close", () => {
        if (this.ws === ws) this.ws = null;
        this.info = null;
        this.failAll();
      });
    });
    return this.connecting;
  }

  async describe(): Promise<DeviceInfo> {
    await this.ensureConnected();
    if (this.info) return this.info;
    return new Promise<DeviceInfo>((resolve) => {
      this.infoWaiters.push(resolve);
      setTimeout(() => resolve(this.info ?? { id: this.deviceId, name: this.deviceId, platform: process.platform, tools: [], ownerId: "unknown" }), this.timeoutMs);
    });
  }

  async call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult> {
    const parsed = parseToolCallInput(input);
    await this.ensureConnected();
    if (!this.ws || this.ws.readyState !== 1) throw new DeviceOfflineError(this.deviceId);
    const ws = this.ws;
    const result = new Promise<ToolCallResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(parsed.id);
        reject(new DeviceOfflineError(this.deviceId));
      }, this.timeoutMs);
      this.pending.set(parsed.id, { resolve, reject, timer });
      signal?.addEventListener("abort", () => {
        const pending = this.pending.get(parsed.id);
        if (!pending) return;
        this.pending.delete(parsed.id);
        clearTimeout(pending.timer);
        sendJson(ws, { type: "cancel", id: parsed.id });
        pending.reject(new DeviceOfflineError(this.deviceId));
      }, { once: true });
    });
    sendJson(ws, { type: "call", call: parsed });
    return result;
  }

  cancel(id: string): void {
    if (this.ws && this.ws.readyState === 1) sendJson(this.ws, { type: "cancel", id });
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new DeviceOfflineError(this.deviceId));
    }
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
    this.failAll();
  }
}
