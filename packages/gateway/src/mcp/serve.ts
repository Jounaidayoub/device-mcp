import {
  type AuthInfo,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { JsonObject } from "@device-mcp/core";
import { GATEWAY_INSTRUCTIONS } from "./guide";
import type { ToolSpec } from "./tools";

export async function serveMcp(
  tools: ToolSpec[],
  request: Request,
  authInfo: AuthInfo,
): Promise<Response> {
  const server = new McpServer(
    {
      name: "device-mcp-gateway",
      version: "0.1.0",
    },
    { instructions: GATEWAY_INSTRUCTIONS },
  );
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args) => tool.handler((args ?? {}) as JsonObject, request.signal),
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request, { authInfo });
}
