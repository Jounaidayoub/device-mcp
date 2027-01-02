import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SKILL_LIMITS } from "@modelcontextprotocol/server/ext/skills";
import type { Skill, SkillWarning } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import type {
  DeviceSkillFile,
  DeviceSkillInfo,
} from "@device-mcp/core";
import type { HostActivity } from "./activity/events.js";

export interface SkillFileReadResult {
  content: string;
  encoding: "utf8" | "base64";
  mimeType: string;
  size: number;
  digest: string;
}

export interface StartSkillCatalogOptions {
  dir: string;
  pollIntervalMs?: number;
  debounceMs?: number;
  signal?: AbortSignal;
  onWarning?(warning: SkillWarning): void;
  onError?(error: unknown): void;
  activity?: HostActivity;
}

export interface SkillCatalog {
  skills(): readonly DeviceSkillInfo[];
  readFile(skillName: string, filePath: string): Promise<SkillFileReadResult>;
  subscribe(listener: () => void): () => void;
  reload(): Promise<{ ok: true } | { ok: false; error: unknown }>;
  close(): Promise<void>;
}

const SKILL_URI_SCHEME = "skill://";
const MANIFEST_SUFFIX = "/SKILL.md";
const SKIPPED_DIRS = new Set([".git", "node_modules"]);
const TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".py",
  ".sh",
  ".css",
  ".html",
  ".xml",
  ".csv",
  ".sql",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".h",
  ".cpp",
]);
const MIME_BY_EXTENSION: Record<string, string> = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".ts": "text/typescript",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".css": "text/css",
  ".html": "text/html",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".csv": "text/csv",
  ".sql": "application/sql",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".java": "text/x-java-source",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++src",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

function isPathWithin(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function decodeUriSegments(rawPath: string): string[] | null {
  if (!rawPath) return null;
  const rawSegments = rawPath.split("/");
  const segments: string[] = [];
  for (const raw of rawSegments) {
    if (!raw) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    segments.push(decoded);
  }
  return segments;
}

function validateRelativeFilePath(filePath: string): string[] {
  if (
    !filePath ||
    filePath.includes("\0") ||
    filePath.includes("\\") ||
    filePath.startsWith("/") ||
    path.isAbsolute(filePath)
  ) {
    throw new Error(`Invalid skill file path: ${filePath}`);
  }
  const segments = filePath.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new Error(`Invalid skill file path: ${filePath}`);
    }
  }
  return segments;
}

function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return Object.hasOwn(MIME_BY_EXTENSION, ext)
    ? MIME_BY_EXTENSION[ext]!
    : "application/octet-stream";
}

function encodeSkillFileContent(
  filePath: string,
  bytes: Uint8Array,
): { content: string; encoding: "utf8" | "base64" } {
  const ext = path.extname(filePath).toLowerCase();
  const tryText = TEXT_EXTENSIONS.has(ext) || !bytes.includes(0);
  if (tryText && !bytes.includes(0)) {
    try {
      return { content: utf8Decoder.decode(bytes), encoding: "utf8" };
    } catch {}
  }
  return {
    content: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
    encoding: "base64",
  };
}

function sha256Digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function mapSkillEntry(
  rootDir: string,
  entry: Skill,
  warn: (warning: SkillWarning) => void,
): DeviceSkillInfo | null {
  if (!entry.uri.startsWith(SKILL_URI_SCHEME) || !entry.uri.endsWith(MANIFEST_SUFFIX)) {
    warn({ path: entry.uri, message: "unexpected skill URI format (skill skipped)" });
    return null;
  }
  const skillPrefix = entry.uri.slice(0, -MANIFEST_SUFFIX.length);
  const rawDirPath = skillPrefix.slice(SKILL_URI_SCHEME.length);
  const dirSegments = decodeUriSegments(rawDirPath);
  if (!dirSegments) {
    warn({ path: entry.uri, message: "invalid skill directory URI (skill skipped)" });
    return null;
  }
  const baseDir = path.resolve(rootDir, ...dirSegments);
  if (!isPathWithin(rootDir, baseDir)) {
    warn({ path: entry.uri, message: "skill directory escapes skills root (skill skipped)" });
    return null;
  }
  if (entry.resources === "dynamic") {
    warn({ path: entry.uri, message: "dynamic skill resources are not supported (skill skipped)" });
    return null;
  }
  const resourcePrefix = `${skillPrefix}/`;
  const files: DeviceSkillFile[] = [];
  for (const resource of entry.resources) {
    if (!resource.uri.startsWith(resourcePrefix)) {
      warn({ path: resource.uri, message: "resource URI escapes skill directory (skill skipped)" });
      return null;
    }
    const rawRelPath = resource.uri.slice(resourcePrefix.length);
    const fileSegments = decodeUriSegments(rawRelPath);
    if (!fileSegments) {
      warn({ path: resource.uri, message: "invalid resource URI path (skill skipped)" });
      return null;
    }
    const resolvedFile = path.resolve(baseDir, ...fileSegments);
    if (!isPathWithin(baseDir, resolvedFile)) {
      warn({ path: resource.uri, message: "resource path escapes skill directory (skill skipped)" });
      return null;
    }
    files.push({
      path: fileSegments.join("/"),
      size: resource.size,
      digest: resource.digest,
    });
  }
  files.sort((a, b) => compareStrings(a.path, b.path));
  if (files.length === 0 || !files.some((file) => file.path === "SKILL.md")) {
    warn({ path: entry.uri, message: "skill manifest is missing SKILL.md (skill skipped)" });
    return null;
  }
  const frontmatter = { ...entry.frontmatter };
  return {
    name: frontmatter.name,
    description: frontmatter.description,
    frontmatter,
    baseDir,
    files,
  };
}

async function computeDirectorySignature(rootDir: string): Promise<string> {
  let rootStat: Stats;
  try {
    rootStat = await stat(rootDir);
  } catch (error) {
    if (isErrnoCode(error, "ENOENT")) return "missing";
    return `error:${error instanceof Error ? error.message : String(error)}`;
  }
  if (!rootStat.isDirectory()) return "not-a-directory";
  const records: string[] = [];
  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isErrnoCode(error, "ENOENT")) return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let info: Stats;
      try {
        info = await lstat(fullPath);
      } catch (error) {
        if (isErrnoCode(error, "ENOENT")) continue;
        throw error;
      }
      if (info.isSymbolicLink()) {
        records.push(`${relPath}\0symlink\0${info.size}\0${info.mtimeMs}`);
        continue;
      }
      if (info.isDirectory()) {
        records.push(`${relPath}\0dir\0${info.size}\0${info.mtimeMs}`);
        await walk(fullPath, relPath);
        continue;
      }
      records.push(`${relPath}\0file\0${info.size}\0${info.mtimeMs}`);
    }
  };
  try {
    await walk(rootDir, "");
  } catch (error) {
    return `error:${error instanceof Error ? error.message : String(error)}`;
  }
  records.sort(compareStrings);
  return records.join("\n");
}

async function loadSkillList(
  resolvedDir: string,
  warn: (warning: SkillWarning) => void,
): Promise<DeviceSkillInfo[]> {
  let rootStat: Stats;
  try {
    rootStat = await stat(resolvedDir);
  } catch (error) {
    if (isErrnoCode(error, "ENOENT")) return [];
    throw error;
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Skills path is not a directory: ${resolvedDir}`);
  }
  let loaded;
  try {
    loaded = await loadSkills(resolvedDir, { onWarning: warn });
  } catch (error) {
    try {
      await stat(resolvedDir);
    } catch (statError) {
      if (isErrnoCode(statError, "ENOENT")) return [];
    }
    throw error;
  }
  const sortedEntries = [...loaded.entries].sort((a, b) =>
    compareStrings(a.uri, b.uri),
  );
  const result: DeviceSkillInfo[] = [];
  const seenNames = new Set<string>();
  for (const entry of sortedEntries) {
    const mapped = mapSkillEntry(resolvedDir, entry, warn);
    if (!mapped) continue;
    if (seenNames.has(mapped.name)) {
      warn({
        path: entry.uri,
        message: `duplicate skill name "${mapped.name}" (skill skipped)`,
      });
      continue;
    }
    seenNames.add(mapped.name);
    result.push(mapped);
  }
  return result;
}

export async function startSkillCatalog(
  options: StartSkillCatalogOptions,
): Promise<SkillCatalog> {
  const resolvedDir = path.resolve(options.dir);
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const debounceMs = options.debounceMs ?? 200;
  const warn = (warning: SkillWarning): void => {
    options.onWarning?.(warning);
  };
  let current: DeviceSkillInfo[] = [];
  let byName = new Map<string, { info: DeviceSkillInfo; fileSet: Set<string> }>();
  const listeners = new Set<() => void>();
  let snapshot = "";
  let polling = false;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const clearDebounce = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const stopWatching = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    clearDebounce();
  };

  const notify = (): void => {
    if (closing) return;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {}
    }
  };

  const applySkills = (next: DeviceSkillInfo[]): void => {
    const changed = !isDeepStrictEqual(current, next);
    current = next;
    byName = new Map(
      next.map((info) => [
        info.name,
        { info, fileSet: new Set(info.files.map((file) => file.path)) },
      ]),
    );
    if (changed) notify();
  };

  const doReload = async (): Promise<{ ok: true } | { ok: false; error: unknown }> => {
    if (closing || options.signal?.aborted) {
      return { ok: false, error: new Error("Skill catalog is closed") };
    }
    const nextSnapshot = await computeDirectorySignature(resolvedDir);
    let next: DeviceSkillInfo[];
    try {
      next = await loadSkillList(resolvedDir, warn);
    } catch (error) {
      snapshot = nextSnapshot;
      options.onError?.(error);
      return { ok: false, error };
    }
    snapshot = nextSnapshot;
    if (closing || options.signal?.aborted) {
      return { ok: false, error: new Error("Skill catalog is closed") };
    }
    applySkills(next);
    return { ok: true };
  };

  const reload = (): Promise<{ ok: true } | { ok: false; error: unknown }> => {
    if (closing || options.signal?.aborted) {
      return Promise.resolve({ ok: false, error: new Error("Skill catalog is closed") });
    }
    const run = chain.then(doReload);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const onAbort = (): void => {
    stopWatching();
  };

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      closing = true;
      options.signal?.removeEventListener("abort", onAbort);
      stopWatching();
      listeners.clear();
      await chain;
    })();
    return closePromise;
  };

  if (options.signal) {
    if (options.signal.aborted) {
      closing = true;
    } else {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  if (!closing) {
    await reload();
    if (!closing && !options.signal?.aborted) {
      pollTimer = setInterval(() => {
        if (closing || options.signal?.aborted || polling) return;
        polling = true;
        void computeDirectorySignature(resolvedDir)
          .then((next) => {
            if (closing || options.signal?.aborted || next === snapshot) return;
            snapshot = next;
            clearDebounce();
            debounceTimer = setTimeout(() => {
              debounceTimer = null;
              if (closing || options.signal?.aborted) return;
              void reload();
            }, debounceMs);
          })
          .catch(() => {})
          .finally(() => {
            polling = false;
          });
      }, pollIntervalMs);
      pollTimer.unref();
    }
  }

  return {
    skills(): readonly DeviceSkillInfo[] {
      return current;
    },
    async readFile(
      skillName: string,
      filePath: string,
    ): Promise<SkillFileReadResult> {
      if (typeof skillName !== "string" || !skillName) {
        throw new Error("Invalid skill name");
      }
      if (typeof filePath !== "string") {
        throw new Error("Invalid skill file path");
      }
      const segments = validateRelativeFilePath(filePath);
      const entry = byName.get(skillName);
      if (!entry) {
        throw new Error(`Unknown skill "${skillName}"`);
      }
      if (!entry.fileSet.has(filePath)) {
        throw new Error(`File "${filePath}" is not in skill "${skillName}"`);
      }
      const candidate = path.resolve(entry.info.baseDir, ...segments);
      if (!isPathWithin(resolvedDir, candidate) || !isPathWithin(entry.info.baseDir, candidate)) {
        throw new Error(`Skill file path escapes skill directory: ${filePath}`);
      }
      const [realRoot, realBase, realFile] = await Promise.all([
        realpath(resolvedDir),
        realpath(entry.info.baseDir),
        realpath(candidate),
      ]);
      if (
        !isPathWithin(realRoot, realBase) ||
        !isPathWithin(realBase, realFile) ||
        !isPathWithin(realRoot, realFile)
      ) {
        throw new Error(`Skill file escapes skills directory: ${filePath}`);
      }
      const flags =
        process.platform === "win32"
          ? constants.O_RDONLY
          : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
      const handle = await open(candidate, flags);
      try {
        const info = await handle.stat();
        if (!info.isFile()) {
          throw new Error(`Skill file is not a regular file: ${filePath}`);
        }
        if (info.size > SKILL_LIMITS.bytes) {
          throw new Error(
            `Skill file exceeds maximum size (${SKILL_LIMITS.bytes} bytes): ${filePath}`,
          );
        }
        const buffer = await handle.readFile();
        if (buffer.byteLength > SKILL_LIMITS.bytes) {
          throw new Error(
            `Skill file exceeds maximum size (${SKILL_LIMITS.bytes} bytes): ${filePath}`,
          );
        }
        const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const { content, encoding } = encodeSkillFileContent(filePath, bytes);
        return {
          content,
          encoding,
          mimeType: inferMimeType(filePath),
          size: bytes.byteLength,
          digest: sha256Digest(bytes),
        };
      } finally {
        await handle.close();
      }
    },
    subscribe(listener: () => void): () => void {
      if (closing) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    close,
  };
}
