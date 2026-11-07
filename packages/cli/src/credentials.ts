import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const credentialSchema = z.object({
  deviceId: z.string().min(1),
  credential: z.string().min(1),
  gatewayUrl: z.string().min(1),
  name: z.string().min(1),
  ownerId: z.string().min(1).default("pending"),
  pairedAt: z.string().min(1),
});
export type Credential = z.infer<typeof credentialSchema>;

export function configDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "device-mcp");
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "device-mcp");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "device-mcp");
}

export function credentialPath(): string {
  return join(configDir(), "credentials.json");
}

export async function saveCredential(credential: Credential): Promise<string> {
  const dir = configDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
  const path = credentialPath();
  await writeFile(path, JSON.stringify(credential, null, 2), { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
  return path;
}

export async function loadCredential(): Promise<Credential | null> {
  try {
    const raw = await readFile(credentialPath(), "utf8");
    return credentialSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function clearCredential(): Promise<void> {
  await rm(credentialPath(), { force: true });
}
