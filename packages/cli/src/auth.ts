import { stripTrailingSlash, sleep } from "./config.js";

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export function authBaseUrl(gatewayUrl: string): string {
  return `${stripTrailingSlash(gatewayUrl)}/api/auth`;
}

async function parseJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorMessage(status: number, body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const message = record.message ?? record.error ?? record.error_description;
    if (typeof message === "string" && message) {
      return `${status}: ${message}`;
    }
  }
  return `request failed with status ${status}`;
}

export async function signup(input: {
  gatewayUrl: string;
  email: string;
  password: string;
  name?: string;
}): Promise<string> {
  return emailSession(input, "/sign-up/email");
}

export async function login(input: {
  gatewayUrl: string;
  email: string;
  password: string;
}): Promise<string> {
  return emailSession(input, "/sign-in/email");
}

async function emailSession(
  input: { gatewayUrl: string; email: string; password: string; name?: string },
  path: string,
): Promise<string> {
  const response = await fetch(`${authBaseUrl(input.gatewayUrl)}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      ...(input.name ? { name: input.name } : {}),
      rememberMe: true,
    }),
  });
  const body = await parseJson(response);
  if (!response.ok) {
    throw new Error(errorMessage(response.status, body));
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (typeof record.token === "string" && record.token) {
      return record.token;
    }
    if (typeof record.access_token === "string" && record.access_token) {
      return record.access_token;
    }
    const setCookie = response.headers.get("set-cookie") ?? "";
    const match = setCookie.match(/better-auth\.session_token=([^;]+)/);
    if (match) {
      const value = match[1];
      if (value) {
        return decodeURIComponent(value);
      }
    }
  }
  throw new Error("no session token in response");
}

export async function requestDeviceCode(input: {
  gatewayUrl: string;
  clientId: string;
  scope?: string;
}): Promise<DeviceCodeResponse> {
  const response = await fetch(`${authBaseUrl(input.gatewayUrl)}/device/code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: input.clientId,
      ...(input.scope ? { scope: input.scope } : {}),
    }),
  });
  const body = await parseJson(response);
  if (!response.ok) {
    throw new Error(errorMessage(response.status, body));
  }
  if (typeof body !== "object" || body === null) {
    throw new Error("invalid device code response");
  }
  const record = body as Record<string, unknown>;
  const deviceCode = record.device_code;
  const userCode = record.user_code;
  const verificationUri = record.verification_uri;
  const verificationUriComplete = record.verification_uri_complete;
  if (
    typeof deviceCode !== "string" ||
    typeof userCode !== "string" ||
    typeof verificationUri !== "string"
  ) {
    throw new Error("invalid device code response");
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete:
      typeof verificationUriComplete === "string"
        ? verificationUriComplete
        : verificationUri,
    expiresIn: typeof record.expires_in === "number" ? record.expires_in : 600,
    interval: typeof record.interval === "number" ? record.interval : 5,
  };
}

export async function pollForSessionToken(input: {
  gatewayUrl: string;
  deviceCode: string;
  clientId: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  onPending?: (elapsedSeconds: number) => void;
}): Promise<string> {
  let intervalSeconds = input.intervalSeconds;
  const deadline = Date.now() + input.expiresInSeconds * 1000;
  const startedAt = Date.now();
  for (;;) {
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
      },
    );
    const body = await parseJson(response);
    if (typeof body === "object" && body !== null) {
      const record = body as Record<string, unknown>;
      if (typeof record.access_token === "string" && record.access_token) {
        return record.access_token;
      }
      const code = record.error ?? record.code;
      if (code === "authorization_pending") {
        input.onPending?.(Math.floor((Date.now() - startedAt) / 1000));
        await sleep(intervalSeconds * 1000);
        continue;
      }
      if (code === "slow_down") {
        intervalSeconds += 5;
        await sleep(intervalSeconds * 1000);
        continue;
      }
      if (code === "access_denied") {
        throw new Error("device authorization denied");
      }
      if (code === "expired_token") {
        throw new Error("device code expired");
      }
      if (typeof code === "string" && code) {
        const description =
          typeof record.error_description === "string"
            ? record.error_description
            : code;
        throw new Error(description);
      }
    }
    if (!response.ok) {
      throw new Error(errorMessage(response.status, body));
    }
    await sleep(intervalSeconds * 1000);
  }
}
