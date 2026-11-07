import { WebSocket } from "ws";
import { handleDeviceMessage, parseWsMessage, sendJson, type HostLike } from "./dispatch.js";

export interface WsClientOptions {
  url: string;
  token?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export class WsClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly controllers = new Map<string, AbortController>();

  constructor(
    private readonly host: HostLike,
    private readonly options: WsClientOptions,
  ) {}

  get isConnected(): boolean {
    return this.ws?.readyState === 1;
  }

  connect(): Promise<void> {
    this.stopped = false;
    return this.open();
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.options.url, {
        headers: this.options.token ? { authorization: `Bearer ${this.options.token}` } : {},
      });
      this.ws = ws;
      ws.on("open", () => {
        this.attempt = 0;
        void this.host.describe().then((info) => sendJson(ws, { type: "hello", info }));
        resolve();
      });
      ws.on("message", (data) => {
        let message;
        try {
          message = parseWsMessage(data);
        } catch {
          return;
        }
        void handleDeviceMessage(this.host, message, (value) => sendJson(ws, value), this.controllers);
      });
      ws.on("error", () => {
        reject(new Error(`WsClient connect failed: ${this.options.url}`));
      });
      ws.on("close", () => {
        for (const controller of this.controllers.values()) controller.abort();
        this.controllers.clear();
        if (!this.stopped) this.scheduleReconnect();
      });
    });
  }

  private scheduleReconnect(): void {
    const base = this.options.reconnectBaseMs ?? 250;
    const max = this.options.reconnectMaxMs ?? 5_000;
    const delay = Math.min(base * 2 ** this.attempt, max);
    this.attempt += 1;
    this.timer = setTimeout(() => {
      void this.open().catch(() => undefined);
    }, delay);
  }

  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    await new Promise<void>((resolve) => {
      ws.once("close", () => resolve());
      ws.close();
      setTimeout(() => resolve(), 500);
    });
  }
}
