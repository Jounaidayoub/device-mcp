import { z } from "zod";
import {
  INTERNAL_READ_SKILL_TOOL,
  MCP_INSTRUCTIONS_TOOL,
  type DeviceMcpServerInfo,
  type DeviceSkillInfo,
  type JsonObject,
  type ToolCallResult,
  type ToolDefinition,
} from "@device-mcp/core";
import type { ActivityOutcome, GatewayActivity } from "../activity/events";
import { getDeviceChannelStub, snapshotDevice } from "../channelClient";
import {
  listActiveDevices,
  listDisabledMcpServersForOwner,
  listDisabledSkillsForOwner,
} from "../devices";
import { readGatewayConfig, type Env } from "../env";
import { filterDeviceCapabilities } from "./visibility";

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

const skillFilePayloadSchema = z.object({
  skill: z.string().min(1),
  path: z.string().min(1),
  content: z.string(),
  encoding: z.enum(["utf8", "base64"]),
  mimeType: z.string().min(1),
  size: z.number().int().nonnegative(),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});
export type SkillFilePayload = z.infer<typeof skillFilePayloadSchema>;

export interface Device {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly online: boolean;
  readonly tools: readonly ToolDefinition[];
  readonly mcpServers?: readonly DeviceMcpServerInfo[];
  readonly skills?: readonly DeviceSkillInfo[];
  call(
    name: string,
    args: JsonObject,
    signal: AbortSignal,
    context?: DeviceCallContext,
  ): Promise<ToolCallResult>;
  readMcpInstructions?(
    server: string,
    signal: AbortSignal,
    context?: DeviceCallContext,
    options?: { offset?: number; limit?: number },
  ): Promise<ToolCallResult>;
  readSkillFile?(
    skillName: string,
    filePath: string,
    signal: AbortSignal,
    context?: DeviceCallContext,
  ): Promise<SkillFilePayload>;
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
  const [rows, disabledMcpByDevice, disabledSkillsByDevice] = userId
    ? await Promise.all([
        listActiveDevices(env, userId),
        listDisabledMcpServersForOwner(env, userId),
        listDisabledSkillsForOwner(env, userId),
      ])
    : [
        [],
        new Map<string, Set<string>>(),
        new Map<string, Set<string>>(),
      ];
  const config = readGatewayConfig(env);
  const callTimeoutMs = options.callTimeoutMs ?? config.deviceCallTimeoutMs;
  const loaded = await Promise.all(
    rows.map(async (row) => {
      const stub = getDeviceChannelStub(env, row.id);
      const state = await snapshotDevice(env, row.id, config.onlineProbeTimeoutMs);
      const info = state?.info ?? null;
      const notice = state?.notice ?? null;
      const id = row.id;
      const name = info?.name ?? row.name;
      const platform = info?.platform ?? row.platform;
      const online = info !== null;
      const disabledServers = disabledMcpByDevice.get(id) ?? new Set<string>();
      const disabledSkills = disabledSkillsByDevice.get(id) ?? new Set<string>();
      const filtered = info
        ? filterDeviceCapabilities(info, disabledServers, disabledSkills)
        : null;
      const tools = filtered?.tools ?? [];
      const mcpServers = filtered?.visibleServers ?? [];
      const skills = filtered?.visibleSkills ?? [];

      const invokeRpc = async (
        toolName: string,
        args: JsonObject,
        signal: AbortSignal,
        operation: "device" | "discovery",
        context?: DeviceCallContext,
        validate?: () => void,
      ): Promise<ToolCallResult> => {
        const callId = crypto.randomUUID();
        const startedAt = Date.now();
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
          validate?.();
          if (signal.aborted) {
            throw new DeviceUnavailableError("Tool call aborted.", "aborted");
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
      };

      const device: Device = {
        id,
        name,
        platform,
        online,
        tools,
        mcpServers,
        skills,
        call(toolName, args, signal, context) {
          return invokeRpc(toolName, args, signal, "device", context, () => {
            if (!tools.some((tool) => tool.name === toolName)) {
              throw new DeviceUnavailableError(
                `Device ${name} does not provide ${toolName}.`,
                "not_found",
              );
            }
          });
        },
        readMcpInstructions(server, signal, context, opts) {
          const args: JsonObject = {
            server,
            ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
            ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
          };
          return invokeRpc(
            MCP_INSTRUCTIONS_TOOL,
            args,
            signal,
            "discovery",
            context,
            () => {
              if (!mcpServers.some((entry) => entry.name === server)) {
                throw new DeviceUnavailableError(
                  `Unknown MCP server "${server}" on device ${name}.`,
                  "not_found",
                );
              }
            },
          );
        },
        async readSkillFile(skillName, filePath, signal, context) {
          const result = await invokeRpc(
            INTERNAL_READ_SKILL_TOOL,
            { skill: skillName, path: filePath },
            signal,
            "discovery",
            context,
            () => {
              const skill = skills.find((entry) => entry.name === skillName);
              if (!skill) {
                throw new DeviceUnavailableError(
                  `Unknown skill "${skillName}" on device ${name}.`,
                  "not_found",
                );
              }
              if (!skill.files.some((file) => file.path === filePath)) {
                throw new DeviceUnavailableError(
                  `Skill "${skillName}" does not contain file "${filePath}".`,
                  "not_found",
                );
              }
            },
          );
          if (result.isError) {
            throw new DeviceUnavailableError(
              resultText(result) || `Failed to read "${filePath}" from skill "${skillName}".`,
              "not_found",
            );
          }
          const parsed = skillFilePayloadSchema.safeParse(result.structuredContent);
          if (!parsed.success) {
            throw new DeviceUnavailableError(
              `Device ${name} returned an invalid skill file payload.`,
            );
          }
          return parsed.data;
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
