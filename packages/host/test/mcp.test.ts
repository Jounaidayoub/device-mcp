import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { ToolNotFoundError, type JsonObject } from "@device-mcp/core";
import { createDeviceHost, startMcpServers } from "../dist/index.js";
import type { DeviceHost, McpExecutor } from "../dist/index.js";

function serverScript(options: {
  instructions?: string;
  title?: string;
  description?: string;
  toolName?: string;
}): string {
  const metadata = [
    options.title ? `title: ${JSON.stringify(options.title)},` : "",
    options.description
      ? `description: ${JSON.stringify(options.description)},`
      : "",
  ].join("");
  const instructions =
    options.instructions !== undefined
      ? `instructions: ${JSON.stringify(options.instructions)},`
      : "";
  const toolName = options.toolName ?? "ping";
  return `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    write({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: {
          name: "fixture-mcp",
          version: "1.0.0",
          ${metadata}
        },
        ${instructions}
      }
    });
  } else if (message.method === "tools/list") {
    write({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          {
            name: ${JSON.stringify(toolName)},
            description: "Test tool",
            inputSchema: { type: "object", properties: {} }
          }
        ]
      }
    });
  } else if (message.method === "tools/call") {
    write({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: "called:" + message.params.name }]
      }
    });
  } else if (message.id !== undefined) {
    write({ jsonrpc: "2.0", id: message.id, result: {} });
  }
});
`;
}

async function startServer(
  name: string,
  options: {
    instructions?: string;
    title?: string;
    description?: string;
    toolName?: string;
  },
): Promise<McpExecutor> {
  const executors = await startMcpServers({
    [name]: {
      command: [
        process.execPath,
        "--input-type=module",
        "-e",
        serverScript(options),
      ],
    },
  });
  assert.equal(executors.length, 1);
  return executors[0]!;
}

function makeHost(mcp: McpExecutor[]): DeviceHost {
  return createDeviceHost({
    id: crypto.randomUUID(),
    name: "test-host",
    cwd: process.cwd(),
    mcp,
  });
}

function resultText(result: {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
}): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

async function callInstructions(host: DeviceHost, args: JsonObject) {
  return host.execute({
    id: crypto.randomUUID(),
    name: "mcp_instructions",
    arguments: args,
  });
}

describe("proxied MCP server instructions", () => {
  it("captures instructions and exposes listing and full read through mcp_instructions", async () => {
    const executor = await startServer("browse", {
      title: "Browser Guide",
      instructions: "First line guide.\nSecond line detail.",
    });
    const host = makeHost([executor]);
    try {
      const definition = host.info.tools.find(
        (tool) => tool.name === "mcp_instructions",
      );
      assert.ok(definition);
      assert.match(definition.description, /local MCP servers/);
      assert.match(definition.description, /\{server\}/);
      assert.equal(
        (definition.inputSchema as { properties?: Record<string, unknown> })
          .properties?.server !== undefined,
        true,
      );
      assert.ok(
        host.info.tools.some((tool) => tool.name === "browse_ping"),
      );

      const listed = await callInstructions(host, {});
      assert.equal(listed.isError ?? false, false);
      assert.equal(
        resultText(listed),
        "- browse (Browser Guide): First line guide.",
      );

      const full = await callInstructions(host, { server: "browse" });
      assert.equal(full.isError ?? false, false);
      assert.equal(
        resultText(full),
        "First line guide.\nSecond line detail.",
      );
    } finally {
      await host.close?.();
    }
  });

  it("truncates long instructions with a clear note", async () => {
    const long = "A".repeat(5_000);
    const executor = await startServer("browse", { instructions: long });
    const host = makeHost([executor]);
    try {
      const result = await callInstructions(host, { server: "browse" });
      const text = resultText(result);
      assert.equal(result.isError ?? false, false);
      assert.equal(text.startsWith("A".repeat(4_000)), true);
      assert.match(
        text,
        /Instructions truncated: showing first 4000 of 5000 characters\./,
      );
    } finally {
      await host.close?.();
    }
  });

  it("truncates by Unicode code points without splitting surrogate pairs", async () => {
    const prefix = "a".repeat(3_999);
    const instructions = `${prefix}😀${"b".repeat(100)}`;
    const executor = await startServer("browse", { instructions });
    const host = makeHost([executor]);
    try {
      const result = await callInstructions(host, { server: "browse" });
      const text = resultText(result);
      assert.equal(result.isError ?? false, false);
      const [truncated] = text.split("\n\n[Instructions truncated:");
      assert.equal(truncated, `${prefix}😀`);
      assert.equal(Array.from(truncated ?? "").length, 4_000);
      assert.match(text, /showing first 4000 of 4100 characters\./);
    } finally {
      await host.close?.();
    }
  });

  it("truncates one-line summaries by Unicode code points", async () => {
    const first = `${"a".repeat(156)}😀${"z".repeat(10)}`;
    const executor = await startServer("browse", {
      instructions: `${first}\nSecond line.`,
    });
    const host = makeHost([executor]);
    try {
      const result = await callInstructions(host, {});
      assert.equal(
        resultText(result),
        `- browse: ${"a".repeat(156)}😀...`,
      );
    } finally {
      await host.close?.();
    }
  });

  it("lists multiple servers with sanitized, capped metadata and description fallback", async () => {
    const browse = await startServer("browse", {
      title: "Browser\nGuide",
      instructions: "Browse first line.\nBrowse second line.",
    });
    const docs = await startServer("docs", {
      description: `Docs\r${"d".repeat(100)}`,
      instructions: "Docs first line\rDocs second line",
    });
    const host = makeHost([browse, docs]);
    try {
      const result = await callInstructions(host, {});
      assert.equal(
        resultText(result),
        [
          "- browse (Browser Guide): Browse first line.",
          `- docs (Docs ${"d".repeat(72)}...): Docs first line`,
        ].join("\n"),
      );
      const docsFull = await callInstructions(host, { server: "docs" });
      assert.equal(resultText(docsFull), "Docs first line\rDocs second line");
    } finally {
      await host.close?.();
    }
  });

  it("returns a clear error with known server names for unknown server", async () => {
    const executor = await startServer("browse", {
      instructions: "Browse guide.",
    });
    const host = makeHost([executor]);
    try {
      const result = await callInstructions(host, { server: "missing" });
      assert.equal(result.isError, true);
      const text = resultText(result);
      assert.match(text, /Unknown MCP server "missing"/);
      assert.match(text, /browse/);
    } finally {
      await host.close?.();
    }
  });

  it("omits mcp_instructions when no proxied server publishes instructions", async () => {
    const executor = await startServer("browse", {});
    const host = makeHost([executor]);
    try {
      const names = host.info.tools.map((tool) => tool.name);
      assert.equal(names.includes("mcp_instructions"), false);
      assert.equal(names.includes("browse_ping"), true);
    } finally {
      await host.close?.();
    }
  });

  it("reserves mcp_instructions from proxied tools even when no instructions are published", async () => {
    const executor = await startServer("mcp", {
      toolName: "instructions",
    });
    const host = makeHost([executor]);
    try {
      const names = host.info.tools.map((tool) => tool.name);
      assert.deepEqual([...names].sort(), ["bash", "edit", "read", "write"]);
      await assert.rejects(
        () => callInstructions(host, {}),
        (error: unknown) => {
          assert.ok(error instanceof ToolNotFoundError);
          return true;
        },
      );
    } finally {
      await host.close?.();
    }
  });

  it("keeps mcp_instructions separate from a colliding proxied tool name", async () => {
    const executor = await startServer("mcp", {
      toolName: "instructions",
      instructions: "Guide body.",
    });
    const host = makeHost([executor]);
    try {
      const matching = host.info.tools.filter(
        (tool) => tool.name === "mcp_instructions",
      );
      assert.equal(matching.length, 1);
      const result = await callInstructions(host, {});
      assert.equal(resultText(result), "- mcp: Guide body.");
      const full = await callInstructions(host, { server: "mcp" });
      assert.equal(resultText(full), "Guide body.");
    } finally {
      await host.close?.();
    }
  });
});
