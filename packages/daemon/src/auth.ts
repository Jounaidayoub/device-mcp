import { setTimeout as sleep } from "node:timers/promises";
import { normalizeGatewayUrl, stripTrailingSlash } from "./config.js";

export const DEFAULT_CLIENT_ID = "device-mcp-cli";

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

function authBaseUrl(gatewayUrl: string): string {
  return `${stripTrailingSlash(normalizeGatewayUrl(gatewayUrl))}/api/auth`;
}

export async function readGatewayJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 64 * 1024) throw new Error("Gateway response is too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

function safeStatusError(status: number): Error {
  return new Error(`request failed with status ${status}`);
}

export function assertVerificationUrl(
  raw: string,
  gatewayUrl: string,
): string {
  if (typeof raw !== "string" || !raw || raw.length > 2048) {
    throw new Error("invalid device verification URL");
  }
  if (/[\u0000-\u001f\u007f-\u009f\s]/.test(raw)) {
    throw new Error("invalid device verification URL");
  }
  if (raw.includes("\\")) {
    throw new Error("invalid device verification URL");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid device verification URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("invalid device verification URL");
  }
  if (!url.hostname || url.username || url.password) {
    throw new Error("invalid device verification URL");
  }
  const gateway = new URL(normalizeGatewayUrl(gatewayUrl));
  if (url.origin !== gateway.origin) {
    throw new Error("device verification URL must use the configured gateway origin");
  }
  return raw;
}

export async function requestDeviceCode(input: {
  gatewayUrl: string;
  clientId: string;
  scope?: string;
  signal?: AbortSignal;
}): Promise<DeviceCodeResponse> {
  input.signal?.throwIfAborted();
  const response = await fetch(`${authBaseUrl(input.gatewayUrl)}/device/code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: input.clientId,
      ...(input.scope ? { scope: input.scope } : {}),
    }),
    redirect: "error",
    signal: requestSignal(input.signal),
  });
  const body = await readGatewayJson(response);
  if (!response.ok) {
    throw safeStatusError(response.status);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("invalid device code response");
  }
  const record = body as Record<string, unknown>;
  const deviceCode = record.device_code;
  const userCode = record.user_code;
  const verificationUri = record.verification_uri;
  const verificationUriComplete = record.verification_uri_complete;
  if (
    typeof deviceCode !== "string" ||
    !deviceCode ||
    deviceCode.length > 2048 ||
    typeof userCode !== "string" ||
    !/^[A-Za-z0-9-]{1,64}$/.test(userCode) ||
    typeof verificationUri !== "string" ||
    !verificationUri
  ) {
    throw new Error("invalid device code response");
  }
  const complete =
    typeof verificationUriComplete === "string" && verificationUriComplete
      ? verificationUriComplete
      : verificationUri;
  assertVerificationUrl(verificationUri, input.gatewayUrl);
  const validatedComplete = assertVerificationUrl(complete, input.gatewayUrl);
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete: validatedComplete,
    expiresIn:
      typeof record.expires_in === "number" &&
      Number.isFinite(record.expires_in) &&
      record.expires_in > 0
        ? Math.min(record.expires_in, 900)
        : 600,
    interval:
      typeof record.interval === "number" &&
      Number.isFinite(record.interval) &&
      record.interval > 0
        ? Math.max(1, Math.min(record.interval, 60))
        : 5,
  };
}

export function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(15_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function signOut(input: {
  gatewayUrl: string;
  sessionToken: string;
}): Promise<void> {
  try {
    await fetch(`${authBaseUrl(input.gatewayUrl)}/sign-out`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.sessionToken}`,
      },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
  } catch {}
}

export async function pollForSessionToken(input: {
  gatewayUrl: string;
  deviceCode: string;
  clientId: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  signal?: AbortSignal;
}): Promise<string> {
  let intervalSeconds = input.intervalSeconds;
  const deadline = Date.now() + input.expiresInSeconds * 1000;
  for (;;) {
    input.signal?.throwIfAborted();
    if (Date.now() > deadline) {
      throw new Error("device code expired");
    }
    const response = await fetch(
      `${authBaseUrl(input.gatewayUrl)}/device/token`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: input.deviceCode,
          client_id: input.clientId,
        }),
        redirect: "error",
        signal: requestSignal(input.signal),
      },
    );
    const body = await readGatewayJson(response);
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      if (response.ok && typeof record.access_token === "string" && record.access_token && record.access_token.length <= 8192) {
        return record.access_token;
      }
      const code = record.error ?? record.code;
      if (code === "authorization_pending") {
        await sleep(intervalSeconds * 1000, undefined, { signal: input.signal });
        continue;
      }
      if (code === "slow_down") {
        intervalSeconds += 5;
        await sleep(intervalSeconds * 1000, undefined, { signal: input.signal });
        continue;
      }
      if (code === "access_denied") {
        throw new Error("device authorization denied");
      }
      if (code === "expired_token") {
        throw new Error("device code expired");
      }
      if (typeof code === "string" && code) {
        throw new Error("device authorization failed");
      }
    }
    if (!response.ok) {
      throw safeStatusError(response.status);
    }
    await sleep(intervalSeconds * 1000, undefined, { signal: input.signal });
  }
}
