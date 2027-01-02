import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  DEFAULT_MAX_INLINE_OUTPUT_BYTES,
  mcpServersSchema,
  type McpServers,
} from "@device-mcp/host";

export const defaultGatewayUrl =
  "https://devicemcp.jounaid.dev";

export const DEFAULT_PING_INTERVAL_MS = 30_000;
export const DEFAULT_PONG_TIMEOUT_MS = 10_000;
export const DEFAULT_GATEWAY_STALE_THRESHOLD_MS = 75_000;

const positiveIntTextSchema = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive());
const daemonStateSchema = z.object({
  desiredConnected: z.boolean(),
  setupSeen: z.boolean(),
});
const daemonStateReadSchema = daemonStateSchema.partial();
const mcpConfigSchema = z.object({ servers: mcpServersSchema });
const credentialString = (limit: number) => z.string().refine(
  (value) => value.length <= limit && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value),
);
const credentialLabelSchema = credentialString(512).optional();
const credentialShapeSchema = z.object({
  gatewayUrl: z.string(),
  deviceId: credentialLabelSchema,
  deviceToken: credentialString(8192).refine((value) => !/\s/.test(value)).optional(),
  deviceName: credentialLabelSchema,
  platform: credentialLabelSchema,
});

export interface StoredCredential {
  gatewayUrl: string;
  deviceId?: string;
  deviceToken?: string;
  deviceName?: string;
  platform?: string;
}

export type DaemonState = z.infer<typeof daemonStateSchema>;

export interface DeviceRuntimeConfig {
  maxInlineOutputBytes: number;
  spillDir?: string;
  cwd: string;
  pingIntervalMs: number;
  pongTimeoutMs: number;
}

export interface CredentialFile {
  credential: StoredCredential | null;
  hadSessionToken: boolean;
}

export interface StateFile {
  state: DaemonState;
  exists: boolean;
}

const defaultDaemonState: DaemonState = {
  desiredConnected: true,
  setupSeen: false,
};

export function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function normalizeGatewayUrl(value: string): string {
  if (typeof value !== "string") {
    throw new Error("gateway URL must be a string");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("gateway URL is required");
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error("gateway URL must not contain whitespace or control characters");
  }
  if (trimmed.includes("?")) {
    throw new Error("gateway URL must not include a query");
  }
  if (trimmed.includes("#")) {
    throw new Error("gateway URL must not include a fragment");
  }
  if (trimmed.includes("\\")) {
    throw new Error("gateway URL must not include backslashes");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("gateway URL must be a valid HTTP(S) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("gateway URL must use http or https");
  }
  if (!url.hostname) {
    throw new Error("gateway URL must include a host");
  }
  if (url.username || url.password) {
    throw new Error("gateway URL must not include credentials");
  }
  const pathname = stripTrailingSlash(url.pathname);
  const normalized = `${url.origin}${pathname}`;
  if (normalized.length > 2048) throw new Error("gateway URL is too long");
  return normalized;
}

export function daemonConfigDir(): string {
  const override = process.env.DEVICE_MCP_CONFIG_DIR?.trim();
  if (override) return resolve(override);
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
  return join(daemonConfigDir(), "credential.json");
}

export function mcpConfigPath(): string {
  return join(daemonConfigDir(), "mcp.json");
}

export function skillsDir(): string {
  return join(daemonConfigDir(), "skills");
}

export function statePath(): string {
  return join(daemonConfigDir(), "state.json");
}

export function parsePositiveIntEnv(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  const parsed = positiveIntTextSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed.data;
}

export function deviceRuntimeConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DeviceRuntimeConfig {
  const maxInlineOutputBytes = parsePositiveIntEnv(
    "DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES",
    env.DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES,
    DEFAULT_MAX_INLINE_OUTPUT_BYTES,
  );
  const pingIntervalMs = parsePositiveIntEnv(
    "DEVICE_MCP_PING_INTERVAL_MS",
    env.DEVICE_MCP_PING_INTERVAL_MS,
    DEFAULT_PING_INTERVAL_MS,
  );
  const pongTimeoutMs = parsePositiveIntEnv(
    "DEVICE_MCP_PONG_TIMEOUT_MS",
    env.DEVICE_MCP_PONG_TIMEOUT_MS,
    DEFAULT_PONG_TIMEOUT_MS,
  );
  const staleThresholdMs = parsePositiveIntEnv(
    "GATEWAY_SOCKET_STALE_THRESHOLD_MS",
    env.GATEWAY_SOCKET_STALE_THRESHOLD_MS,
    DEFAULT_GATEWAY_STALE_THRESHOLD_MS,
  );
  if (pingIntervalMs + pongTimeoutMs >= staleThresholdMs) {
    throw new Error(
      `DEVICE_MCP_PING_INTERVAL_MS + DEVICE_MCP_PONG_TIMEOUT_MS must be less than the gateway stale threshold (${staleThresholdMs}ms)`,
    );
  }
  const spillDir = env.DEVICE_MCP_SPILL_DIR?.trim() || undefined;
  const cwd = env.DEVICE_MCP_CWD?.trim() || process.cwd();
  return {
    maxInlineOutputBytes,
    ...(spillDir !== undefined ? { spillDir } : {}),
    cwd,
    pingIntervalMs,
    pongTimeoutMs,
  };
}

export async function readMcpServers(): Promise<McpServers> {
  const path = mcpConfigPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  const root = mcpConfigSchema.safeParse(parsed);
  if (!root.success) {
    throw new Error(`${path}: expected { "servers": { ... } }`);
  }
  return root.data.servers;
}

function parseCredentialValue(
  value: unknown,
  path = credentialPath(),
): CredentialFile {
  const parsed = credentialShapeSchema.safeParse(value);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (typeof field === "string" && Object.hasOwn(credentialShapeSchema.shape, field)) {
      throw new Error(`${path}: invalid credential field ${field}`);
    }
    throw new Error(`${path}: invalid credential`);
  }
  const { gatewayUrl, deviceId, deviceToken, deviceName, platform } = parsed.data;
  const hadSessionToken = Object.prototype.hasOwnProperty.call(value, "sessionToken");
  const credential: StoredCredential = {
    gatewayUrl: normalizeGatewayUrl(gatewayUrl),
    ...(deviceId !== undefined ? { deviceId: deviceId.trim() } : {}),
    ...(deviceToken !== undefined ? { deviceToken } : {}),
    ...(deviceName !== undefined ? { deviceName: deviceName.trim() } : {}),
    ...(platform !== undefined ? { platform: platform.trim() } : {}),
  };
  return { credential, hadSessionToken };
}

async function readTextFile(path: string): Promise<string | null> {
  try {
    const before = await lstat(path);
    if (!before.isFile() || (process.platform !== "win32" && before.uid !== process.geteuid!())) {
      throw new Error(`${path}: expected a regular file owned by the current user`);
    }
    const flags = process.platform === "win32" ? constants.O_RDONLY :
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const handle = await open(path, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 64 * 1024 ||
          (process.platform !== "win32" && info.uid !== process.geteuid!())) {
        throw new Error(`${path}: invalid Device MCP state file`);
      }
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readCredentialFile(): Promise<CredentialFile> {
  const path = credentialPath();
  const raw = await readTextFile(path);
  if (raw === null) {
    return { credential: null, hadSessionToken: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${path}: invalid credential JSON`);
  }
  return parseCredentialValue(parsed, path);
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.platform !== "win32" &&
      (info.uid !== process.geteuid!() || (info.mode & 0o022) !== 0))) {
    throw new Error(`${dir}: expected a user-owned configuration directory that other users cannot write`);
  }
  const tempPath = join(
    dir,
    `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(
      tempPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tempPath, path);
  } catch (error) {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

export async function writeCredential(
  credential: StoredCredential,
): Promise<void> {
  const path = credentialPath();
  const parsed = parseCredentialValue(credential, path).credential;
  await writeAtomic(path, `${JSON.stringify(parsed, null, 2)}\n`);
}

export async function readDaemonState(): Promise<StateFile> {
  const path = statePath();
  const raw = await readTextFile(path);
  if (raw === null) {
    return { state: { ...defaultDaemonState }, exists: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${path}: invalid daemon state JSON`);
  }
  const stateData = daemonStateReadSchema.safeParse(parsed);
  if (!stateData.success) throw new Error(`${path}: invalid daemon state`);
  const record = stateData.data;
  const desiredConnected =
    record.desiredConnected === undefined
      ? defaultDaemonState.desiredConnected
      : record.desiredConnected;
  const setupSeen =
    record.setupSeen === undefined ? defaultDaemonState.setupSeen : record.setupSeen;
  return {
    state: { desiredConnected, setupSeen },
    exists: true,
  };
}

export async function writeDaemonState(state: DaemonState): Promise<void> {
  const parsed = daemonStateSchema.safeParse(state);
  if (!parsed.success) throw new Error("invalid daemon state");
  const content = `${JSON.stringify(
    {
      desiredConnected: parsed.data.desiredConnected,
      setupSeen: parsed.data.setupSeen,
    },
    null,
    2,
  )}\n`;
  await writeAtomic(statePath(), content);
}

export function isRegisteredCredential(
  credential: StoredCredential | null,
): credential is StoredCredential & { deviceId: string; deviceToken: string } {
  return Boolean(credential?.deviceId && credential?.deviceToken);
}
