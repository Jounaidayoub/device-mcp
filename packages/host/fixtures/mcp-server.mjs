import fs from "node:fs";
import { Server } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

if (process.env.MCP_FAIL_START === "1") {
  process.exit(1);
}

const pidFile = process.env.MCP_PID_FILE;
if (pidFile) {
  fs.writeFileSync(pidFile, String(process.pid));
}

const startDelayMs = Number(process.env.MCP_START_DELAY_MS ?? "0");
if (Number.isFinite(startDelayMs) && startDelayMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, startDelayMs));
}

function parseTools(text) {
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("expected tool array");
  return parsed.map((item) => {
    if (typeof item === "string") {
      return { name: item, description: `tool ${item}` };
    }
    return {
      name: String(item.name),
      description: String(item.description ?? ""),
    };
  });
}

const dynamicFile = process.env.MCP_DYNAMIC_FILE ?? "";
let tools = (process.env.MCP_TOOLS ?? "ping")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean)
  .map((name) => ({ name, description: `tool ${name}` }));
let lastDynamicText = "";
if (dynamicFile) {
  try {
    const text = fs.readFileSync(dynamicFile, "utf8");
    lastDynamicText = text;
    tools = parseTools(text);
  } catch {}
}

const server = new Server(
  { name: "mcp-test-fixture", version: "0.0.0" },
  { capabilities: { tools: { listChanged: true } } },
);

server.setRequestHandler("tools/list", async () => ({
  tools: tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: {
      type: "object",
      properties: {
        waitMs: { type: "number" },
        message: { type: "string" },
      },
    },
  })),
}));

server.setRequestHandler("tools/call", async (request) => {
  const args = request.params.arguments ?? {};
  if (typeof args.waitMs === "number" && args.waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, args.waitMs));
  }
  const detail =
    typeof args.message === "string" ? args.message : JSON.stringify(args);
  return {
    content: [{ type: "text", text: `${request.params.name}:${detail}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);

if (dynamicFile) {
  setInterval(() => {
    let text;
    try {
      text = fs.readFileSync(dynamicFile, "utf8");
    } catch {
      return;
    }
    if (text === lastDynamicText) return;
    let next;
    try {
      next = parseTools(text);
    } catch {
      return;
    }
    lastDynamicText = text;
    tools = next;
    void server.sendToolListChanged();
  }, 30);
}
