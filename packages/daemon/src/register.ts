import { normalizeGatewayUrl, stripTrailingSlash } from "./config.js";
import { readGatewayJson, requestSignal } from "./auth.js";

export interface RegisteredDevice {
  id: string;
  name: string;
  platform: string;
  token: string;
}

export async function registerDevice(input: {
  gatewayUrl: string;
  sessionToken: string;
  name: string;
  platform: string;
  signal?: AbortSignal;
}): Promise<RegisteredDevice> {
  input.signal?.throwIfAborted();
  const response = await fetch(
    `${stripTrailingSlash(normalizeGatewayUrl(input.gatewayUrl))}/devices/register`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.sessionToken}`,
      },
      body: JSON.stringify({ name: input.name, platform: input.platform }),
      redirect: "error",
      signal: requestSignal(input.signal),
    },
  );
  const body = await readGatewayJson(response);
  if (!response.ok) {
    throw new Error(`device registration failed with status ${response.status}`);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("invalid device registration response");
  }
  const record = body as Record<string, unknown>;
  const { id, name, platform, token } = record;
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 256 ||
    typeof name !== "string" ||
    !name ||
    name.length > 512 ||
    typeof platform !== "string" ||
    !platform ||
    platform.length > 64 ||
    typeof token !== "string" ||
    !token ||
    token.length > 8192 ||
    /\s/.test(token)
  ) {
    throw new Error("invalid device registration response");
  }
  return { id, name, platform, token };
}

export async function revokeSelf(input: {
  gatewayUrl: string;
  deviceToken: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  try {
    input.signal?.throwIfAborted();
    const response = await fetch(
      `${stripTrailingSlash(normalizeGatewayUrl(input.gatewayUrl))}/device/self`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${input.deviceToken}` },
        redirect: "error",
        signal: requestSignal(input.signal),
      },
    );
    await response.body?.cancel().catch(() => {});
    return (
      response.status === 204 ||
      response.status === 401 ||
      response.status === 404
    );
  } catch {
    return false;
  }
}
