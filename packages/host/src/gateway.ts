import WebSocket from "ws";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DEVICE_REVOKED_CLOSE_CODE,
  coreErrorToResult,
  DeviceAuthRejectedError,
  DeviceIdentityMismatchError,
  protocolMessageSchema,
  toCoreError,
} from "@device-mcp/core";
import type { GatewayOutcome, HostActivity } from "./activity/events.js";
import { gatewayDisconnectReason } from "./activity/events.js";
import { emitHostActivity } from "./activity/observe.js";
import type { DeviceHost } from "./host.js";

export interface ConnectDeviceOptions {
  gatewayUrl: string;
  deviceId: string;
  token: string;
  host: DeviceHost;
  onFatal?: (error: Error) => void;
  onOpen?: () => void;
  onDisconnected?: () => void;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  activity?: HostActivity;
}

export interface DeviceConnectionHandle {
  close(): void;
}

const baseDelayMs = 1000;
const maxDelayMs = 30000;
const defaultPingIntervalMs = 30000;
const defaultPongTimeoutMs = 10000;

function toDeviceWsUrl(gatewayUrl: string): string {
  const url = new URL(gatewayUrl.replace(/\/+$/, ""));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = `${basePath}/api/device/ws`;
  return url.toString();
}

function closeDetail(code: number, reason: Buffer): string {
  const text = reason.toString();
  return text ? `${code}: ${text}` : `${code}`;
}

export function connectDevice(
  options: ConnectDeviceOptions,
): DeviceConnectionHandle {
  const { host, token, deviceId, onFatal, onOpen, activity } = options;
  const pingIntervalMs = options.pingIntervalMs ?? defaultPingIntervalMs;
  const pongTimeoutMs = options.pongTimeoutMs ?? defaultPongTimeoutMs;
  for (const [label, value] of [
    ["pingIntervalMs", pingIntervalMs],
    ["pongTimeoutMs", pongTimeoutMs],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`${label} must be a positive integer`);
    }
  }
  if (host.info.id !== deviceId) {
    throw new DeviceIdentityMismatchError(deviceId, host.info.id);
  }
  const url = toDeviceWsUrl(options.gatewayUrl);
  let closed = false;
  let fatal = false;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let helloSent = false;
  let unsubscribe: (() => void) | null = null;
  let controllers: Map<string, AbortController> | null = null;

  function releaseSubscription(): void {
    unsubscribe?.();
    unsubscribe = null;
  }

  function clearHeartbeat(): void {
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongTimer !== null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
  }

  function sendTo(ws: WebSocket, message: unknown): void {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(message));
  }

  function send(message: unknown): void {
    if (socket) sendTo(socket, message);
  }

  function abortCalls(map: Map<string, AbortController> | null): void {
    if (!map) return;
    for (const controller of map.values()) {
      controller.abort(gatewayDisconnectReason);
    }
    map.clear();
  }

  function settle(error: Error, outcome: GatewayOutcome): void {
    if (fatal || closed) return;
    fatal = true;
    releaseSubscription();
    helloSent = false;
    clearHeartbeat();
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    abortCalls(controllers);
    controllers = null;
    emitHostActivity(activity, { type: "gateway.fatal", outcome });
    onFatal?.(error);
  }

  function scheduleReconnect(): void {
    if (closed || fatal) return;
    const delay = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, delay);
  }

  async function handleMessage(
    raw: string,
    ws: WebSocket,
    calls: Map<string, AbortController>,
  ): Promise<void> {
    if (raw === "pong") return;
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = protocolMessageSchema.safeParse(decoded);
    if (!parsed.success) return;
    const value = parsed.data;
    switch (value.type) {
      case "call": {
        const controller = new AbortController();
        calls.set(value.call.id, controller);
        try {
          const result = await host.execute(value.call, controller.signal);
          sendTo(ws, { type: "result", id: value.call.id, result });
        } catch (error) {
          sendTo(ws, {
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
          if (calls.get(value.call.id) === controller) {
            calls.delete(value.call.id);
          }
        }
        return;
      }
      case "cancel":
        calls.get(value.id)?.abort();
        return;
      case "hostChanged":
      case "hello":
      case "result":
        return;
    }
  }

  function connect(): void {
    if (closed || fatal) return;
    helloSent = false;
    let opened = false;
    emitHostActivity(activity, { type: "gateway.connecting", attempt });
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
      handshakeTimeout: 15_000,
    });
    const socketControllers = new Map<string, AbortController>();
    socket = ws;
    controllers = socketControllers;
    ws.on("open", () => {
      if (closed || fatal || socket !== ws) {
        ws.close();
        return;
      }
      attempt = 0;
      helloSent = false;
      send({ type: "hello", info: host.info });
      helloSent = true;
      opened = true;
      emitHostActivity(activity, { type: "gateway.connected" });
      clearHeartbeat();
      pingTimer = setInterval(() => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        if (pongTimer !== null) return;
        ws.send("ping");
        pongTimer = setTimeout(() => {
          pongTimer = null;
          if (socket === ws) {
            ws.terminate();
          }
        }, pongTimeoutMs);
      }, pingIntervalMs);
      ws.once("close", () => options.onDisconnected?.());
      onOpen?.();
    });
    ws.on("message", (data: WebSocket.RawData) => {
      if (closed || fatal || socket !== ws) return;
      const text = data.toString();
      if (text === "pong") {
        if (pongTimer !== null) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        return;
      }
      void handleMessage(text, ws, socketControllers);
    });
    ws.on("unexpected-response", (request, response) => {
      response.resume();
      request.destroy();
      const status = response.statusCode ?? 0;
      if (status === 401 || status === 403) {
        settle(new DeviceAuthRejectedError(deviceId), "auth_rejected");
        ws.terminate();
        return;
      }
      if (status === 408 || status === 429 || status >= 500) {
        ws.terminate();
        return;
      }
      settle(new Error(`device websocket rejected with status ${status}`), "rejected");
      ws.terminate();
    });
    ws.on("error", () => {});
    ws.on("close", (code, reason) => {
      if (opened) emitHostActivity(activity, { type: "gateway.disconnected" });
      abortCalls(socketControllers);
      if (socket !== ws) return;
      socket = null;
      controllers = null;
      helloSent = false;
      clearHeartbeat();
      if (closed || fatal) return;
      if (code === DEVICE_REVOKED_CLOSE_CODE) {
        settle(new DeviceAuthRejectedError(deviceId), "auth_rejected");
        return;
      }
      if (
        code === DEVICE_REPLACED_CLOSE_CODE ||
        code === 4009 ||
        code === 1008
      ) {
        settle(
          new Error(`device connection closed (${closeDetail(code, reason)})`),
          code === DEVICE_REPLACED_CLOSE_CODE ? "replaced" : "rejected",
        );
        return;
      }
      scheduleReconnect();
    });
  }

  unsubscribe = host.subscribe((info) => {
    if (closed || fatal || !helloSent) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    send({ type: "hostChanged", info });
  });

  connect();

  return {
    close(): void {
      if (closed) return;
      closed = true;
      releaseSubscription();
      helloSent = false;
      clearHeartbeat();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      abortCalls(controllers);
      controllers = null;
      if (socket) {
        socket.close();
        socket = null;
      }
    },
  };
}
