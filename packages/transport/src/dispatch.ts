import {
  coreErrorToResult,
  errorResult,
  parseProtocolMessage,
  toCoreError,
  type DeviceInfo,
  type ProtocolMessage,
  type ToolCallInput,
  type ToolCallResult,
} from "@device-mcp/core";
import type { WebSocket } from "ws";

export interface HostLike {
  describe(): Promise<DeviceInfo>;
  execute(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult>;
}

export async function runCall(
  host: HostLike,
  input: ToolCallInput,
  signal?: AbortSignal,
): Promise<ToolCallResult> {
  try {
    return await host.execute(input, signal);
  } catch (cause) {
    return coreErrorToResult(
      toCoreError(cause, { toolCallId: input.id, toolName: input.name }),
    );
  }
}

export function sendJson(ws: WebSocket, value: unknown): void {
  if (ws.readyState === 1) ws.send(JSON.stringify(value));
}

export function parseWsMessage(data: unknown): ProtocolMessage {
  const text = Buffer.isBuffer(data)
    ? data.toString("utf8")
    : Array.isArray(data)
      ? Buffer.concat(data).toString("utf8")
      : String(data);
  return parseProtocolMessage(JSON.parse(text));
}

export async function handleDeviceMessage(
  host: HostLike,
  message: ProtocolMessage,
  send: (value: unknown) => void,
  controllers: Map<string, AbortController>,
): Promise<void> {
  if (message.type === "call") {
    const controller = new AbortController();
    controllers.set(message.call.id, controller);
    const result = await runCall(host, message.call, controller.signal);
    controllers.delete(message.call.id);
    send({ type: "result", id: message.call.id, result });
    return;
  }
  if (message.type === "cancel") {
    controllers.get(message.id)?.abort();
    return;
  }
}

export function tokenMatches(
  req: { headers: Record<string, string | string[] | undefined>; url?: string },
  token: string | undefined,
): boolean {
  if (!token) return true;
  const auth = req.headers.authorization ?? req.headers.Authorization ?? "";
  const bearer = Array.isArray(auth) ? auth[0] ?? "" : auth;
  if (bearer === `Bearer ${token}`) return true;
  if (req.url) {
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.searchParams.get("token") === token) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export { errorResult };
