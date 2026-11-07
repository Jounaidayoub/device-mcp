import {
  McpServer,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import {
  coreErrorToResult,
  listDevices,
  routeToolCall,
  toCoreError,
  toolNames,
  type DeviceRegistry,
  type ToolName,
} from "@device-mcp/core";
import * as z from "zod";
import { buildToolInputSchema, getPiToolMeta } from "./tool-metadata.js";

export const MCP_RESOURCE = "https://device-mcp.local/mcp";

export function resolveSubFromExtra(extra: unknown): string | undefined {
  if (typeof extra !== "object" || extra === null) return undefined;
  const sub = (extra as { sub?: unknown }).sub;
  return typeof sub === "string" && sub.length > 0 ? sub : undefined;
}

export function authInfoForSub(sub: string): AuthInfo {
  return { token: "", clientId: sub, scopes: [], extra: { sub } };
}

export function createMcpServer(registry: DeviceRegistry): McpServer {
  const server = new McpServer({
    name: "device-mcp-gateway",
    version: "0.0.0",
  });

  server.registerTool(
    "list_devices",
    {
      description:
        "List devices owned by the authenticated user, with online flags.",
      inputSchema: z.object({}),
    },
    async (_args, ctx) => {
      const sub = resolveSubFromExtra(ctx.http?.authInfo?.extra);
      if (!sub) {
        return coreErrorToResult(
          toCoreError(new Error("Authentication required"), {
            toolCallId: String(ctx.mcpReq.id),
            toolName: "list_devices",
          }),
        );
      }
      const devices = await listDevices(registry, sub);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(devices) }],
        structuredContent: { devices },
      };
    },
  );

  for (const name of toolNames as readonly ToolName[]) {
    const meta = getPiToolMeta(name);
    server.registerTool(
      name,
      {
        description: meta.description,
        inputSchema: buildToolInputSchema(name),
      },
      async (args, ctx) => {
        const sub = resolveSubFromExtra(ctx.http?.authInfo?.extra);
        if (!sub) {
          return coreErrorToResult(
            toCoreError(new Error("Authentication required"), {
              toolCallId: String(ctx.mcpReq.id),
              toolName: name,
            }),
          );
        }
        const { device, ...toolArgs } = args as {
          device: string;
        } & Record<string, unknown>;
        try {
          return await routeToolCall({
            registry,
            sub,
            deviceId: device,
            name,
            args: toolArgs,
          });
        } catch (cause) {
          return coreErrorToResult(
            toCoreError(cause, {
              toolCallId: String(ctx.mcpReq.id),
              toolName: name,
            }),
          );
        }
      },
    );
  }

  return server;
}
