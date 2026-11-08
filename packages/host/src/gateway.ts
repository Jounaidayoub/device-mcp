import WebSocket from "ws";
import {
  coreErrorToResult,
  isProtocolMessage,
  toCoreError,
} from "@device-mcp/core";
import type { DeviceHost } from "./host.js";

export interface ConnectDeviceOptions {
  gatewayUrl: string;
  deviceId: string;
  token: string;
  host: DeviceHost;
}

export interface DeviceConnectionHandle {
  close(): void;
}

const baseDelayMs = 1000;
const maxDelayMs = 30000;

function toDeviceWsUrl(gatewayUrl: string): string {
  const url = new URL(gatewayUrl.replace(/\/+$/, ""));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = `${basePath}/device/ws`;
  return url.toString();
}

export function connectDevice(
  options: ConnectDeviceOptions,
): DeviceConnectionHandle {
  const { host, token } = options;
  const url = toDeviceWsUrl(options.gatewayUrl);
  let closed = false;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  const controllers = new Map<string, AbortController>();

  function send(message: unknown): void {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  async function handleMessage(raw: string): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isProtocolMessage(value)) {
      return;
    }
    if (value.type === "call") {
      const controller = new AbortController();
      controllers.set(value.call.id, controller);
      try {
        const result = await host.execute(value.call, controller.signal);
        send({ type: "result", id: value.call.id, result });
      } catch (error) {
        send({
          type: "result",
          id: value.call.id,
          result: coreErrorToResult(
            toCoreError(error, {
              toolCallId: value.call.id,
              toolName: value.call.name,
            }),
          ),
        });
      } finally {
        controllers.delete(value.call.id);
      }
    } else if (value.type === "cancel") {
      controllers.get(value.id)?.abort();
    }
  }

  function connect(): void {
    socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    socket.on("open", () => {
      attempt = 0;
      send({ type: "hello", info: host.info });
    });
    socket.on("message", (data: WebSocket.RawData) => {
      void handleMessage(data.toString());
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      socket = null;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      if (closed) {
        return;
      }
      const delay = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
      attempt += 1;
      timer = setTimeout(connect, delay);
    });
  }

  connect();

  return {
    close(): void {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      if (socket) {
        socket.close();
        socket = null;
      }
    },
  };
}
