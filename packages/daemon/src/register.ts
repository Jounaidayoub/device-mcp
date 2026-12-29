import { z } from "zod";
import { normalizeGatewayUrl, stripTrailingSlash } from "./config.js";
import { readGatewayJson, requestSignal } from "./auth.js";

const boundedString = (max: number) => z.string().min(1).refine((value) => value.length <= max);
const registeredDeviceSchema = z.object({
  id: boundedString(256),
  name: boundedString(512),
  platform: boundedString(64),
  token: boundedString(8192).refine((value) => !/\s/.test(value)),
});

export type RegisteredDevice = z.infer<typeof registeredDeviceSchema>;

export async function registerDevice(input: {
  gatewayUrl: string;
  sessionToken: string;
  name: string;
  platform: string;
  signal?: AbortSignal;
}): Promise<RegisteredDevice> {
  input.signal?.throwIfAborted();
  const response = await fetch(
    `${stripTrailingSlash(normalizeGatewayUrl(input.gatewayUrl))}/api/devices/register`,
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
  const parsed = registeredDeviceSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("invalid device registration response");
  }
  return parsed.data;
}

export async function revokeSelf(input: {
  gatewayUrl: string;
  deviceToken: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  try {
    input.signal?.throwIfAborted();
    const response = await fetch(
      `${stripTrailingSlash(normalizeGatewayUrl(input.gatewayUrl))}/api/device/self`,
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
