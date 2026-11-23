import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { McpServerConfig, McpServers } from "@device-mcp/host";

export const defaultGatewayUrl =
  "https://device-mcp-gateway.jounaidayoub1.workers.dev";

export interface StoredCredential {
  gatewayUrl: string;
  deviceId?: string;
  deviceToken?: string;
  deviceName?: string;
  platform?: string;
}

export function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function gatewayUrlFromEnv(): string | undefined {
  const raw = process.env.GATEWAY_URL?.trim();
  if (!raw) {
    return undefined;
  }
  return stripTrailingSlash(raw);
}

export function resolveGatewayUrl(explicit?: string): string {
  const value = stripTrailingSlash(explicit ?? "");
  if (value) {
    return value;
  }
  return gatewayUrlFromEnv() ?? defaultGatewayUrl;
}

function configDir(): string {
  const home = homedir();
  let base: string;
  if (process.platform === "win32") {
    base = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  } else if (process.platform === "darwin") {
    base = join(home, "Library", "Application Support");
  } else {
    base = process.env.XDG_CONFIG_HOME ?? join(home, ".config");
  }
  return join(base, "device-mcp");
}

export function credentialPath(): string {
  return join(configDir(), "credential.json");
}

export function mcpConfigPath(): string {
  return join(configDir(), "mcp.json");
}

export async function readMcpServers(): Promise<McpServers> {
  const path = mcpConfigPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  const servers =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { servers?: unknown }).servers
      : undefined;
  if (typeof servers !== "object" || servers === null) {
    throw new Error(`${path}: expected { "servers": { ... } }`);
  }
  const result: McpServers = {};
  for (const [name, value] of Object.entries(servers)) {
    const entry = value as Partial<McpServerConfig> | null;
    if (
      !entry ||
      !Array.isArray(entry.command) ||
      entry.command.length === 0 ||
      !entry.command.every((part) => typeof part === "string")
    ) {
      throw new Error(`${path}: server "${name}" needs a non-empty command array`);
    }
    result[name] = entry as McpServerConfig;
  }
  return result;
}

export async function readCredential(): Promise<StoredCredential | null> {
  const path = credentialPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if ("sessionToken" in record) {
    const { sessionToken, ...rest } = record;
    void sessionToken;
    await writeCredential(rest as unknown as StoredCredential);
    return rest as unknown as StoredCredential;
  }
  return parsed as StoredCredential;
}

export async function writeCredential(
  credential: StoredCredential,
): Promise<string> {
  const path = credentialPath();
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(credential, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return path;
}

export async function saveCredential(
  partial: Partial<StoredCredential> & { gatewayUrl: string },
): Promise<string> {
  const existing = await readCredential();
  const merged: StoredCredential = {
    ...(existing ?? { gatewayUrl: partial.gatewayUrl }),
    ...partial,
  };
  return writeCredential(merged);
}

export async function clearDeviceCredential(): Promise<void> {
  const existing = await readCredential();
  if (!existing) return;
  await writeCredential({
    gatewayUrl: existing.gatewayUrl,
    ...(existing.deviceName ? { deviceName: existing.deviceName } : {}),
    ...(existing.platform ? { platform: existing.platform } : {}),
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
