import { fixtureDevices, type DeviceFixture } from "../../dev/fixtures.js";

export const gatewayUrl: string = import.meta.env.VITE_GATEWAY_URL ?? "http://127.0.0.1:7331";
export const pairingUrl: string = import.meta.env.VITE_PAIRING_URL ?? "http://127.0.0.1:5173";
export const isOffline: boolean = import.meta.env.VITE_OFFLINE === "1";

export interface DeviceListItem {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  tools?: string[];
  lastSeen?: string;
}

export async function fetchDevices(): Promise<{ devices: DeviceListItem[]; source: "gateway" | "fixtures" }> {
  if (isOffline) return { devices: fixtureDevices, source: "fixtures" };
  try {
    const response = await fetch(`${gatewayUrl}/devices`, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(String(response.status));
    const data = (await response.json()) as { devices?: DeviceListItem[] };
    if (!Array.isArray(data.devices)) throw new Error("invalid devices payload");
    return { devices: data.devices, source: "gateway" };
  } catch {
    return { devices: fixtureDevices, source: "fixtures" };
  }
}

export async function requestSetupToken(): Promise<{ token: string; expiresAt: string }> {
  const token = `setup_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  if (isOffline) return { token, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  try {
    const response = await fetch(`${gatewayUrl}/pair/setup-token`, { method: "POST", headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(String(response.status));
    const data = (await response.json()) as { token?: string; expiresAt?: string };
    if (!data.token) throw new Error("missing token");
    return { token: data.token, expiresAt: data.expiresAt ?? new Date(Date.now() + 10 * 60_000).toISOString() };
  } catch {
    return { token, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  }
}

export async function revokeDevice(id: string): Promise<void> {
  if (isOffline) return;
  await fetch(`${gatewayUrl}/devices/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => undefined);
}

export type { DeviceFixture };
