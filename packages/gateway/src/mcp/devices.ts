import {
  type JsonObject,
  type ToolCallResult,
  type ToolDefinition,
} from "@device-mcp/core";
import type { ActivityOutcome, GatewayActivity } from "../activity/events";
import type { DeviceChannel } from "../deviceChannel";
import {
  listActiveDevices,
  listDisabledMcpServersForOwner,
} from "../devices";
import { readGatewayConfig, type Env } from "../env";
import {
  filterDeviceTools,
  handleFilteredMcpInstructions,
  MCP_INSTRUCTIONS_TOOL,
} from "./visibility";

type ChannelStub = Pick<DeviceChannel, "snapshot" | "clearNotice" | "callToolOutcome" | "cancelCall">;
type ChannelNamespace = { getByName(id: string): ChannelStub };

export class DeviceUnavailableError extends Error {
  constructor(
    message: string,
    readonly kind?: "offline" | "not_found" | "aborted" | "disconnected" | "timed_out",
  ) {
    super(message);
    this.name = "DeviceUnavailableError";
  }
}

export interface DeviceCallContext {
  readonly executionId?: string;
  readonly oauthAppId?: string;
}

export interface Device {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly online: boolean;
  readonly tools: readonly ToolDefinition[];
  call(
    name: string,
    args: JsonObject,
    signal: AbortSignal,
    context?: DeviceCallContext,
  ): Promise<ToolCallResult>;
}

export interface DeviceNotice {
  readonly device: Device;
  clear(): Promise<void>;
}

export interface UserDevices {
  list(): Device[];
  resolve(identifier: string): Device;
  notices?(): readonly DeviceNotice[];
}

export interface LoadUserDevicesOptions {
  callTimeoutMs?: number;
  activity?: GatewayActivity;
}

export function resolveDevice(
  devices: readonly Device[],
  identifier: string,
): Device {
  const byId = devices.find((device) => device.id === identifier);
  if (byId) return byId;
  const byName = devices.filter((device) => device.name === identifier);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    const online = byName.filter((device) => device.online);
    if (online.length === 1) return online[0]!;
  }
  throw new DeviceUnavailableError(
    byName.length > 1
      ? "Device name is ambiguous. Use the id from devices()."
      : "Device not found. Call devices() and use a device id.",
  );
}

function resultText(result: ToolCallResult): string {
  return result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function callOutcome(error: unknown): ActivityOutcome {
  if (error instanceof DeviceUnavailableError) {
    if (error.kind === "disconnected" || error.kind === "timed_out") {
      return error.kind;
    }
    return error.kind === "aborted" ? "cancelled" : "unavailable";
  }
  return "failed";
}

export async function loadUserDevices(
  env: Env,
  userId: string,
  options: LoadUserDevicesOptions = {},
): Promise<UserDevices> {
  const [rows, disabledByDevice] = userId
    ? await Promise.all([
        listActiveDevices(env, userId),
        listDisabledMcpServersForOwner(env, userId),
      ])
    : [[], new Map<string, Set<string>>()];
  const channels = env.DEVICE_CHANNEL as unknown as ChannelNamespace;
  const callTimeoutMs =
    options.callTimeoutMs ?? readGatewayConfig(env).deviceCallTimeoutMs;
  const loaded = await Promise.all(
    rows.map(async (row) => {
      const stub = channels.getByName(row.id);
      const state = await stub.snapshot().catch(() => null);
      const info = state?.info ?? null;
      const notice = state?.notice ?? null;
      const id = row.id;
      const name = info?.name ?? row.name;
      const platform = info?.platform ?? row.platform;
      const online = info !== null;
      const disabledServers = disabledByDevice.get(id) ?? new Set<string>();
      const filtered = info ? filterDeviceTools(info, disabledServers) : null;
      const tools = filtered?.tools ?? [];
      const device: Device = {
        id,
        name,
        platform,
        online,
        tools,
        async call(toolName, args, signal, context) {
          const callId = crypto.randomUUID();
          const startedAt = Date.now();
          const operation: "device" | "discovery" =
            toolName === "mcp_instructions" ? "discovery" : "device";
          const activity = options.activity;
          const capture = activity?.capture;
          const event = {
            ownerId: userId,
            callId,
            ...(context?.executionId !== undefined
              ? { executionId: context.executionId }
              : {}),
            ...(context?.oauthAppId !== undefined
              ? { oauthAppId: context.oauthAppId }
              : {}),
            deviceId: id,
            deviceName: name,
            platform,
            toolName,
            operation,
          };
          activity?.publish({
            type: "call.started",
            at: startedAt,
            ...event,
            ...(capture?.arguments ? { arguments: args } : {}),
          });
          const finish = (
            outcome: ActivityOutcome,
            output?: unknown,
            detail?: unknown,
          ) => {
            const endedAt = Date.now();
            activity?.publish({
              type: "call.ended",
              at: endedAt,
              ...event,
              ...(output !== undefined ? { output } : {}),
              ...(detail !== undefined ? { detail } : {}),
              outcome,
              durationMs: endedAt - startedAt,
            });
          };
          try {
            if (!info) {
              throw new DeviceUnavailableError(
                `Device ${name} is offline.`,
                "offline",
              );
            }
            if (!tools.some((tool) => tool.name === toolName)) {
              throw new DeviceUnavailableError(
                `Device ${name} does not provide ${toolName}.`,
                "not_found",
              );
            }
            if (signal.aborted) {
              throw new DeviceUnavailableError("Tool call aborted.", "aborted");
            }
            if (toolName === MCP_INSTRUCTIONS_TOOL && filtered?.filteringActive) {
              const local = handleFilteredMcpInstructions(
                filtered.visibleServers,
                args,
              );
              if (local.handled) {
                finish(
                  local.result.isError ? "tool_error" : "succeeded",
                  capture?.output ? local.result : undefined,
                  local.result.isError && capture?.errors
                    ? resultText(local.result)
                    : undefined,
                );
                return local.result;
              }
            }
            let onAbort: (() => void) | undefined;
            const aborted = new Promise<never>((_, reject) => {
              onAbort = () => {
                void stub.cancelCall(callId).catch(() => {});
                reject(
                  new DeviceUnavailableError("Tool call aborted.", "aborted"),
                );
              };
              signal.addEventListener("abort", onAbort, { once: true });
            });
            try {
              const reply = await Promise.race([
                stub.callToolOutcome(
                  {
                    id: callId,
                    name: toolName,
                    arguments: args,
                  },
                  callTimeoutMs,
                ),
                aborted,
              ]);
              if ("outcome" in reply) {
                throw new DeviceUnavailableError(reply.message, reply.outcome);
              }
              const { result } = reply;
              finish(
                result.isError ? "tool_error" : "succeeded",
                capture?.output ? result : undefined,
                result.isError && capture?.errors
                  ? resultText(result)
                  : undefined,
              );
              return result;
            } finally {
              if (onAbort) signal.removeEventListener("abort", onAbort);
            }
          } catch (error) {
            finish(
              callOutcome(error),
              undefined,
              error instanceof Error && capture?.errors
                ? error.message
                : undefined,
            );
            throw error;
          }
        },
      };
      const noticeEntry: DeviceNotice | null =
        online && notice
          ? {
              device,
              clear: () => stub.clearNotice(notice),
            }
          : null;
      return { device, notice: noticeEntry };
    }),
  );
  const devices = loaded.map((entry) => entry.device);
  const notices = loaded.flatMap((entry) =>
    entry.notice ? [entry.notice] : [],
  );

  return {
    list: () => devices,
    resolve: (identifier: string) => resolveDevice(devices, identifier),
    notices: () => notices,
  };
}
