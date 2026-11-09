import { stripTrailingSlash } from "./config.js";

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
}): Promise<RegisteredDevice> {
  const response = await fetch(
    `${stripTrailingSlash(input.gatewayUrl)}/devices/register`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.sessionToken}`,
      },
      body: JSON.stringify({ name: input.name, platform: input.platform }),
    },
  );
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    let message = `device registration failed with status ${response.status}`;
    if (typeof body === "object" && body !== null) {
      const record = body as Record<string, unknown>;
      const detail = record.error ?? record.message;
      if (typeof detail === "string" && detail) {
        message = `${response.status}: ${detail}`;
      }
    }
    throw new Error(message);
  }
  if (typeof body !== "object" || body === null) {
    throw new Error("invalid device registration response");
  }
  const record = body as Record<string, unknown>;
  const { id, name, platform, token } = record;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof platform !== "string" ||
    typeof token !== "string"
  ) {
    throw new Error("invalid device registration response");
  }
  return { id, name, platform, token };
}

export async function revokeSelf(input: {
  gatewayUrl: string;
  deviceToken: string;
}): Promise<boolean> {
  try {
    const response = await fetch(
      `${stripTrailingSlash(input.gatewayUrl)}/device/self`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${input.deviceToken}` },
      },
    );
    return (
      response.status === 204 ||
      response.status === 401 ||
      response.status === 404
    );
  } catch {
    return false;
  }
}
