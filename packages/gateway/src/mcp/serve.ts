import {
  type AuthInfo,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import type { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { GATEWAY_INSTRUCTIONS } from "./guide";
import type { ToolSpec } from "./tools";

export interface ServeMcpOptions {
  readonly tools: readonly ToolSpec[];
  readonly skillsExtension?: SkillsExtension;
  readonly instructions?: string;
}

export async function serveMcp(
  options: ServeMcpOptions,
  request: Request,
  authInfo: AuthInfo,
): Promise<Response> {
  const createServer = () => {
    const server = new McpServer(
      {
        name: "device-mcp-gateway",
        version: "0.1.0",
      },
      { instructions: options.instructions ?? GATEWAY_INSTRUCTIONS },
    );
    for (const tool of options.tools) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.inputSchema },
        async (args) => tool.handler(args ?? {}, request.signal),
      );
    }
    options.skillsExtension?.attach(server);
    return server;
  };
  if (await isLegacyRequest(request)) {
    const server = createServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request, { authInfo });
  }
  const handler = createMcpHandler(createServer, {
    legacy: "reject",
    responseMode: "json",
  });
  return handler.fetch(request, { authInfo });
}
