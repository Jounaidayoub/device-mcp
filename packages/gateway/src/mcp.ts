import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { isCoreError } from "@device-mcp/core";
import type {
  DeviceInfo,
  JsonObject,
  ToolCallInput,
  ToolCallResult,
} from "@device-mcp/core";
import { publicGatewayUrl } from "./auth";
import { createDb } from "./db";
import { jwks } from "./db/schema";
import { listOwnerDevices } from "./devices";
import type { Env } from "./env";

interface ChannelStub {
  describe(): Promise<DeviceInfo | null>;
  callTool(input: ToolCallInput): Promise<ToolCallResult>;
  cancelCall(id: string): Promise<void>;
}

interface ChannelNamespace {
  getByName(id: string): ChannelStub;
}

function challenge(resourceMetadata: string, message: string) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadata}"`,
      },
    },
  );
}

async function verifyAccessToken(
  env: Env,
  token: string,
  issuer: string,
  resource: string,
): Promise<JWTPayload> {
  const header = decodeProtectedHeader(token);
  if (header.typ !== "at+jwt") throw new Error("invalid token type");
  const rows = await createDb(env).select().from(jwks);
  const keys = rows.map((row) => ({
    ...JSON.parse(row.publicKey),
    kid: row.id,
    alg: row.alg ?? "EdDSA",
  }));
  if (keys.length === 0) throw new Error("no signing keys");
  const jwkSet = createLocalJWKSet({ keys });
  const { payload } = await jwtVerify(token, jwkSet, {
    issuer,
    audience: resource,
    requiredClaims: ["azp", "exp", "sub"],
  });
  if (payload.cnf) throw new Error("DPoP-bound tokens not supported");
  return payload;
}

export function createMcpFetch(env: Env, origin: string) {
  const base = publicGatewayUrl(env, origin);
  const resource = `${base}/mcp`;
  const issuer = `${base}/api/auth`;
  const resourceMetadata = `${base}/.well-known/oauth-protected-resource/mcp`;
  return async (request: Request): Promise<Response> => {
    const authorization = request.headers.get("Authorization") ?? "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    if (!token) return challenge(resourceMetadata, "missing authorization header");
    let claims: JWTPayload;
    try {
      claims = await verifyAccessToken(env, token, issuer, resource);
    } catch (error) {
      return challenge(
        resourceMetadata,
        error instanceof Error ? error.message : "invalid token",
      );
    }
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
  };
}
