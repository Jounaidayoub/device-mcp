import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  JsonObject,
  ToolCallContent,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";

export interface McpServerConfig {
  command: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
}

export type McpServers = Record<string, McpServerConfig>;

export interface McpExecutor {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly tools: ToolDefinition[];
  execute(
    toolName: string,
    args: JsonObject,
    signal?: AbortSignal,
  ): Promise<ToolCallResult>;
  close(): Promise<void>;
}

export interface StartMcpOptions {
  onError?(serverName: string, error: unknown): void;
}

interface RawBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

function toContent(blocks: readonly RawBlock[]): ToolCallContent[] {
  const content: ToolCallContent[] = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    } else if (
      block.type === "image" &&
      typeof block.data === "string" &&
      typeof block.mimeType === "string"
    ) {
      content.push({ type: "image", data: block.data, mimeType: block.mimeType });
    }
  }
  return content;
}

async function startServer(
  name: string,
  config: McpServerConfig,
): Promise<McpExecutor> {
  const [command, ...args] = config.command;
  if (!command) {
    throw new Error("command is empty");
  }
  const client = new Client({ name: "device-mcp-host", version: "0.0.0" });
  const transport = new StdioClientTransport({
    command,
    args,
    ...(config.env ? { env: config.env } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
  });
  await client.connect(transport);
  try {
    const instructions = client.getInstructions()?.trim();
    const server = client.getServerVersion();
    const title = server?.title?.trim();
    const description = server?.description?.trim();
    const listed = await client.listTools();
    const originals = new Map<string, string>();
    const tools: ToolDefinition[] = listed.tools.map((tool) => {
      const prefixed = `${name}_${tool.name}`;
      originals.set(prefixed, tool.name);
      return {
        name: prefixed,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema as JsonObject,
      };
    });
    return {
      name,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(instructions ? { instructions } : {}),
      tools,
      async execute(toolName, toolArgs, signal) {
        const original = originals.get(toolName);
        if (original === undefined) {
          throw new Error(`unknown tool ${toolName}`);
        }
        const result = await client.callTool(
          { name: original, arguments: toolArgs },
          signal ? { signal } : undefined,
        );
        const structured = (result as { structuredContent?: unknown })
          .structuredContent;
        return {
          content: toContent(
            ((result as { content?: unknown }).content ?? []) as RawBlock[],
          ),
          ...(structured !== null &&
          typeof structured === "object" &&
          !Array.isArray(structured)
            ? { structuredContent: structured as Record<string, unknown> }
            : {}),
          ...((result as { isError?: boolean }).isError !== undefined
            ? { isError: (result as { isError?: boolean }).isError as boolean }
            : {}),
        };
      },
      async close() {
        await client.close();
      },
    };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

export async function startMcpServers(
  servers: McpServers,
  options: StartMcpOptions = {},
): Promise<McpExecutor[]> {
  const entries = Object.entries(servers).filter(
    ([, config]) => config.enabled !== false,
  );
  const started = await Promise.all(
    entries.map(async ([name, config]) => {
      try {
        return await startServer(name, config);
      } catch (error) {
        options.onError?.(name, error);
        return null;
      }
    }),
  );
  return started.filter((executor): executor is McpExecutor => executor !== null);
}
