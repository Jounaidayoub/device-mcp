import {
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import type { DeviceSkillInfo } from "@device-mcp/core";
import type { Device, DeviceCallContext, UserDevices } from "./devices";

const SKILL_URI_SCHEME = "skill://";
const SKILL_CACHE_TTL_MS = 60_000;

export function skillFileUri(
  deviceId: string,
  skillName: string,
  filePath: string,
): string {
  const encodedPath = filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${SKILL_URI_SCHEME}${encodeURIComponent(deviceId)}/${encodeURIComponent(skillName)}/${encodedPath}`;
}

export function skillEntryUri(deviceId: string, skillName: string): string {
  return skillFileUri(deviceId, skillName, "SKILL.md");
}

interface ParsedSkillUri {
  readonly deviceId: string;
  readonly skillName: string;
  readonly filePath: string;
}

function parseSkillUri(uri: string): ParsedSkillUri | null {
  if (!uri.startsWith(SKILL_URI_SCHEME)) return null;
  const rest = uri.slice(SKILL_URI_SCHEME.length);
  const firstSlash = rest.indexOf("/");
  if (firstSlash <= 0) return null;
  const secondSlash = rest.indexOf("/", firstSlash + 1);
  if (secondSlash <= firstSlash + 1) return null;
  const rawDeviceId = rest.slice(0, firstSlash);
  const rawSkillName = rest.slice(firstSlash + 1, secondSlash);
  const rawFilePath = rest.slice(secondSlash + 1);
  if (!rawFilePath) return null;
  try {
    const deviceId = decodeURIComponent(rawDeviceId);
    const skillName = decodeURIComponent(rawSkillName);
    const segments = rawFilePath.split("/").map((segment) => decodeURIComponent(segment));
    if (
      !deviceId ||
      !skillName ||
      segments.some((segment) => !segment || segment === "." || segment === "..")
    ) {
      return null;
    }
    return {
      deviceId,
      skillName,
      filePath: segments.join("/"),
    };
  } catch {
    return null;
  }
}

function toProtocolSkill(device: Device, skill: DeviceSkillInfo): Skill {
  return {
    uri: skillEntryUri(device.id, skill.name),
    frontmatter: skill.frontmatter,
    resources: skill.files.map((file) => ({
      uri: skillFileUri(device.id, skill.name, file.path),
      digest: file.digest,
      size: file.size,
    })),
  };
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function findVisibleSkill(
  devices: UserDevices,
  deviceId: string,
  skillName: string,
): { device: Device; skill: DeviceSkillInfo } | null {
  const device = devices
    .list()
    .find((entry) => entry.online && entry.id === deviceId);
  if (!device) return null;
  const skill = (device.skills ?? []).find((entry) => entry.name === skillName);
  if (!skill) return null;
  return { device, skill };
}

export function createGatewaySkillsExtension(
  devices: UserDevices,
  signal: AbortSignal,
  context?: DeviceCallContext,
): SkillsExtension {
  const source: SkillSource = {
    async list() {
      const skills: Skill[] = [];
      for (const device of devices.list()) {
        if (!device.online) continue;
        for (const skill of device.skills ?? []) {
          skills.push(toProtocolSkill(device, skill));
        }
      }
      skills.sort((left, right) =>
        left.uri < right.uri ? -1 : left.uri > right.uri ? 1 : 0,
      );
      return { skills };
    },
    async get(uri) {
      const parsed = parseSkillUri(uri);
      if (!parsed || parsed.filePath !== "SKILL.md") return undefined;
      const found = findVisibleSkill(devices, parsed.deviceId, parsed.skillName);
      if (!found) return undefined;
      return toProtocolSkill(found.device, found.skill);
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      const parsed = parseSkillUri(uri);
      if (!parsed) return undefined;
      const found = findVisibleSkill(devices, parsed.deviceId, parsed.skillName);
      if (!found || !found.device.readSkillFile) return undefined;
      if (!found.skill.files.some((file) => file.path === parsed.filePath)) {
        return undefined;
      }
      const payload = await found.device.readSkillFile(
        parsed.skillName,
        parsed.filePath,
        signal,
        context,
      );
      if (payload.encoding === "base64") {
        return {
          bytes: decodeBase64(payload.content),
          mimeType: payload.mimeType,
        };
      }
      return {
        text: payload.content,
        mimeType: payload.mimeType,
      };
    },
  };
  return new SkillsExtension({
    source,
    cacheHint: {
      ttlMs: SKILL_CACHE_TTL_MS,
      cacheScope: "private",
    },
  });
}
