import type {
  DeviceInfo,
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import { listOwnerDevices } from "../devices";
import type { Env } from "../env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
  callTool(input: {
    id: string;
    name: string;
    arguments: JsonObject;
  }): Promise<ToolCallResult>;
  cancelCall(id: string): Promise<void>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

export interface DeviceSummary {
  id: string;
  name: string;
  platform: string;
  online: boolean;
}

export class DeviceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceUnavailableError";
  }
}

export interface UserDevices {
  summaries(): DeviceSummary[];
  toolDefinitions(): ToolDefinition[];
  call(
    device: string,
    name: string,
    args: JsonObject,
    signal: AbortSignal,
  ): Promise<ToolCallResult>;
}

interface Entry {
  summary: DeviceSummary;
  info: DeviceInfo | null;
  stub: ChannelStub;
}

export async function loadUserDevices(
  env: Env,
  userId: string,
): Promise<UserDevices> {
  const rows = userId ? await listOwnerDevices(env, userId) : [];
  const channels = env.DEVICE_CHANNEL as unknown as ChannelNamespace;
  const entries: Entry[] = await Promise.all(
    rows.map(async (row) => {
      const stub = channels.getByName(row.id);
      const info = await stub.describe().catch(() => null);
      return {
        stub,
        info,
        summary: {
          id: row.id,
          name: info?.name ?? row.name,
          platform: info?.platform ?? row.platform,
          online: info !== null,
        },
      };
    }),
  );

  function resolve(device: string): Entry {
    const byId = entries.find((entry) => entry.summary.id === device);
    if (byId) return byId;
    const byName = entries.filter((entry) => entry.summary.name === device);
    if (byName.length === 1) return byName[0]!;
    throw new DeviceUnavailableError(
      byName.length > 1
        ? "Device name is ambiguous. Use the id from list_devices."
        : "Device not found. Call list_devices and use a device id.",
    );
  }

  return {
    summaries: () => entries.map((entry) => entry.summary),
    toolDefinitions() {
      const byName = new Map<string, ToolDefinition>();
      for (const entry of entries) {
        for (const tool of entry.info?.tools ?? []) {
          if (!byName.has(tool.name)) byName.set(tool.name, tool);
        }
      }
      return [...byName.values()];
    },
    async call(device, name, args, signal) {
      const entry = resolve(device);
      if (!entry.info) {
        throw new DeviceUnavailableError(`Device ${entry.summary.name} is offline.`);
      }
      if (!entry.info.tools.some((tool) => tool.name === name)) {
        throw new DeviceUnavailableError(
          `Device ${entry.summary.name} does not provide ${name}.`,
        );
      }
      const id = crypto.randomUUID();
      const cancel = () => void entry.stub.cancelCall(id).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await entry.stub.callTool({ id, name, arguments: args });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  };
}
