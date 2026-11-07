export interface DeviceFixture {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  tools: string[];
  lastSeen?: string;
}

export const fixtureDevices: DeviceFixture[] = [
  { id: "fixture-laptop", name: "studio-laptop", platform: "linux", online: true, tools: ["read", "bash", "edit", "write"], lastSeen: "now" },
  { id: "fixture-server", name: "home-server", platform: "linux", online: true, tools: ["read", "bash", "edit", "write"], lastSeen: "2m ago" },
  { id: "fixture-phone-box", name: "spare-box", platform: "darwin", online: false, tools: ["read", "bash", "edit", "write"], lastSeen: "3h ago" },
];

export const fixtureUser = { name: "Synthetic User", email: "synthetic@example.invalid" };

export const fixtureSetupToken = "setup_synthetic_00000000000000000000000000000000";

export function fixturePairingUrl(token = fixtureSetupToken): string {
  const base = import.meta.env.VITE_PAIRING_URL ?? "http://127.0.0.1:5173";
  return `${base}/pair?token=${encodeURIComponent(token)}`;
}

export function fixtureCliCommand(token = fixtureSetupToken): string {
  const gateway = import.meta.env.VITE_GATEWAY_URL ?? "http://127.0.0.1:7331";
  return `device-mcp pair --token ${token} --gateway ${gateway}`;
}
