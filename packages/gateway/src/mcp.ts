import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { isCoreError } from "@device-mcp/core";
import type {
  DeviceInfo,
  JsonObject,
  ToolCallInput,
  ToolCallResult,
} from "@device-mcp/core";
import { createAuth, publicGatewayUrl } from "./auth";
import { listOwnerDevices } from "./devices";
import { requireMcpAuthInProcess } from "./mcpAuth";
import type { Env } from "./env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
  callTool(input: ToolCallInput): Promise<ToolCallResult>;
  cancelCall(id: string): Promise<void>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

export function createMcpFetch(env: Env, origin: string) {
  const base = publicGatewayUrl(env, origin);
  const resource = `${base}/mcp`;
  const auth = createAuth(env, origin);
  return requireMcpAuthInProcess(
    auth,
    async (request, claims) => {
      const authorization = request.headers.get("Authorization") ?? "";
      const token = authorization.startsWith("Bearer ")
        ? authorization.slice(7)
        : "";
      const userId = typeof claims.sub === "string" ? claims.sub : "";
      const server = new McpServer({
        name: "device-mcp-gateway",
        version: "0.1.0",
      });
      const rows = userId ? await listOwnerDevices(env, userId) : [];
      const channels = new Map<string, ChannelStub>();
      const infos = new Map<string, DeviceInfo>();
      for (const row of rows) {
        const stub = (
          env.DEVICE_CHANNEL as unknown as ChannelNamespace
        ).getByName(row.id);
        channels.set(row.id, stub);
        const info = await stub.describe().catch(() => null);
        if (info) infos.set(row.id, info);
      }
      server.registerTool(
        "list_devices",
        {
          description: "List devices owned by the authenticated user",
          inputSchema: z.object({ device: z.string().optional() }),
        },
        async ({ device }) => {
          const items = rows
            .filter((row) => !device || row.id === device)
            .map((row) => {
              const info = infos.get(row.id);
              return {
                id: row.id,
                name: info?.name ?? row.name,
                platform: info?.platform ?? row.platform,
                online: infos.has(row.id),
              };
            });
          return { content: [{ type: "text" as const, text: JSON.stringify(items) }] };
        },
      );
      const registered = new Set<string>(["list_devices"]);
      for (const row of rows) {
        const stub = channels.get(row.id);
        const info = infos.get(row.id);
        if (!stub || !info) continue;
        for (const tool of info.tools) {
          if (registered.has(tool.name)) continue;
          registered.add(tool.name);
          server.registerTool(
            tool.name,
            {
              description: tool.description,
              inputSchema: z.fromJSONSchema(
                tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0],
              ),
            },
            async (args) => {
              const callId = crypto.randomUUID();
              request.signal.addEventListener("abort", () => {
                void stub.cancelCall(callId).catch(() => {});
              });
              try {
                const result: ToolCallResult = await stub.callTool({
                  id: callId,
                  name: tool.name,
                  arguments: (args ?? {}) as JsonObject,
                });
                return {
                  content: result.content,
                  structuredContent: result.structuredContent,
                  isError: result.isError,
                };
              } catch (error) {
                const message = isCoreError(error)
                  ? error.message
                  : error instanceof Error
                    ? error.message
                    : String(error);
                return {
                  content: [{ type: "text" as const, text: message }],
                  isError: true,
                };
              }
            },
          );
        }
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      const scope = typeof claims.scope === "string" ? claims.scope : "";
      const authInfo = {
        token,
        clientId:
          typeof claims.azp === "string"
            ? claims.azp
            : typeof claims.client_id === "string"
              ? claims.client_id
              : "",
        scopes: scope ? scope.split(" ") : [],
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        resource: new URL(resource),
      };
      return transport.handleRequest(request, { authInfo });
    },
    { resource, issuer: `${base}/api/auth` },
  );
}
