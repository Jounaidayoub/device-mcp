import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { JsonObject } from "@device-mcp/core";
import { createDeviceHost, startMcpServers } from "../dist/index.js";
import type { DeviceHost, McpExecutor } from "../dist/index.js";

interface ListedServer {
  name: string;
  title?: string;
  description?: string;
  hasInstructions: boolean;
  summary?: string;
}

function serverScript(options: {
  instructions?: string;
  title?: string;
  description?: string;
  toolName?: string;
  inputSchema?: unknown;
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
            inputSchema: ${JSON.stringify(options.inputSchema ?? { type: "object", properties: {} })}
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

async function listInstructions(host: DeviceHost): Promise<ListedServer[]> {
  const result = await callInstructions(host, {});
  assert.equal(result.isError ?? false, false);
  return JSON.parse(resultText(result)) as ListedServer[];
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
      assert.equal(definition, undefined);
      assert.ok(
        host.info.tools.some((tool) => tool.name === "browse_ping"),
      );

      const listed = await listInstructions(host);
      assert.deepEqual(listed, [
        {
          name: "browse",
          title: "Browser Guide",
          hasInstructions: true,
          summary: "First line guide.",
        },
      ]);

      assert.deepEqual(host.info.mcpServers, [
        {
          name: "browse",
          title: "Browser Guide",
          hasInstructions: true,
          instructionsSummary: "First line guide.",
          tools: ["browse_ping"],
        },
      ]);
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

  it("truncates long instructions with a clear note and supports offset and limit", async () => {
    const long = `${"A".repeat(4_000)}${"B".repeat(1_000)}`;
    const executor = await startServer("browse", { instructions: long });
    const host = makeHost([executor]);
    try {
      const result = await callInstructions(host, { server: "browse" });
      const text = resultText(result);
      assert.equal(result.isError ?? false, false);
      assert.equal(text.startsWith("A".repeat(4_000)), true);
      assert.match(
        text,
        /Instructions truncated: showing first 4000 of 5000 characters\. Call again with offset=4000 to read more\./,
      );

      const page2 = await callInstructions(host, {
        server: "browse",
        offset: 4_000,
        limit: 600,
      });
      assert.equal(page2.isError ?? false, false);
      const page2Text = resultText(page2);
      assert.equal(page2Text.startsWith("B".repeat(600)), true);
      assert.match(
        page2Text,
        /showing characters 4000-4600 of 5000\. Call again with offset=4600 to read more\./,
      );

      const page3 = await callInstructions(host, {
        server: "browse",
        offset: 4_600,
        limit: 600,
      });
      assert.equal(page3.isError ?? false, false);
      const page3Text = resultText(page3);
      assert.equal(page3Text.startsWith("B".repeat(400)), true);
      assert.match(page3Text, /showing characters 4600-5000 of 5000\./);

      const beyond = await callInstructions(host, {
        server: "browse",
        offset: 5_000,
      });
      assert.equal(beyond.isError ?? false, false);
      assert.match(resultText(beyond), /at or beyond end of instructions/);

      const badOffset = await callInstructions(host, {
        server: "browse",
        offset: -1,
      });
      assert.equal(badOffset.isError, true);

      const badLimit = await callInstructions(host, {
        server: "browse",
        limit: 0,
      });
      assert.equal(badLimit.isError, true);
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
      const listed = await listInstructions(host);
      assert.deepEqual(listed, [
        {
          name: "browse",
          hasInstructions: true,
          summary: `${"a".repeat(156)}😀...`,
        },
      ]);
    } finally {
      await host.close?.();
    }
  });

  it("lists multiple servers with sanitized, capped metadata", async () => {
    const browse = await startServer("browse", {
      title: "Browser\nGuide",
      instructions: "Browse first line.\nBrowse second line.",
    });
    const docs = await startServer("docs", {
      description: `Docs\r${"d".repeat(200)}`,
      instructions: "Docs first line\rDocs second line",
    });
    const host = makeHost([browse, docs]);
    try {
      const listed = await listInstructions(host);
      assert.deepEqual(listed, [
        {
          name: "browse",
          title: "Browser Guide",
          hasInstructions: true,
          summary: "Browse first line.",
        },
        {
          name: "docs",
          description: `Docs ${"d".repeat(152)}...`,
          hasInstructions: true,
          summary: "Docs first line",
        },
      ]);
      const docsFull = await callInstructions(host, { server: "docs" });
      assert.equal(resultText(docsFull), "Docs first line\rDocs second line");
    } finally {
      await host.close?.();
    }
  });

  it("lists all proxied servers in mcpServers without adding mcp_instructions to tools", async () => {
    const names = [
      "alpha",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
      "eta",
      "theta",
    ];
    const executors = await Promise.all(
      names.map((name) => startServer(name, {})),
    );
    const host = makeHost(executors);
    try {
      assert.equal(
        host.info.tools.some((tool) => tool.name === "mcp_instructions"),
        false,
      );
      assert.deepEqual(
        host.info.mcpServers?.map((item) => item.name),
        names,
      );
      const listed = await listInstructions(host);
      assert.deepEqual(
        listed.map((item) => item.name),
        names,
      );
      assert.equal(
        listed.every((item) => item.hasInstructions === false),
        true,
      );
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

  it("serves mcp_instructions internally when a proxied server publishes no instructions", async () => {
    const executor = await startServer("browse", {});
    const host = makeHost([executor]);
    try {
      const names = host.info.tools.map((tool) => tool.name);
      assert.equal(names.includes("mcp_instructions"), false);
      assert.equal(names.includes("browse_ping"), true);
      assert.deepEqual(host.info.mcpServers, [
        { name: "browse", hasInstructions: false, tools: ["browse_ping"] },
      ]);

      const listed = await listInstructions(host);
      assert.deepEqual(listed, [{ name: "browse", hasInstructions: false }]);

      const result = await callInstructions(host, { server: "browse" });
      assert.equal(result.isError ?? false, false);
      assert.equal(
        resultText(result),
        'MCP server "browse" does not publish instructions.',
      );
    } finally {
      await host.close?.();
    }
  });

  it("treats whitespace-only instructions as no instructions across listing and read", async () => {
    const executor: McpExecutor = {
      name: "blank",
      title: "Blank\nServer",
      instructions: "   \n\t ",
      tools: [
        {
          name: "blank_ping",
          description: "Test tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      async execute() {
        return { content: [{ type: "text", text: "called:ping" }] };
      },
      async close() {},
    };
    const host = makeHost([executor]);
    try {
      const listed = await listInstructions(host);
      assert.deepEqual(listed, [
        {
          name: "blank",
          title: "Blank Server",
          hasInstructions: false,
        },
      ]);
      const result = await callInstructions(host, { server: "blank" });
      assert.equal(result.isError ?? false, false);
      assert.equal(
        resultText(result),
        'MCP server "blank" does not publish instructions.',
      );
    } finally {
      await host.close?.();
    }
  });

  it("omits mcp_instructions when there are zero proxied MCP servers", () => {
    const host = makeHost([]);
    const names = host.info.tools.map((tool) => tool.name);
    assert.deepEqual([...names].sort(), ["bash", "edit", "read", "write"]);
    assert.deepEqual(host.info.mcpServers, []);
  });

  it("reserves mcp_instructions from proxied tools even when no instructions are published", async () => {
    const executor = await startServer("mcp", {
      toolName: "instructions",
    });
    const host = makeHost([executor]);
    try {
      const matching = host.info.tools.filter(
        (tool) => tool.name === "mcp_instructions",
      );
      assert.equal(matching.length, 0);
      const listed = await listInstructions(host);
      assert.deepEqual(listed, [{ name: "mcp", hasInstructions: false }]);
      assert.deepEqual(host.info.mcpServers, [
        {
          name: "mcp",
          hasInstructions: false,
          tools: [],
        },
      ]);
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
      assert.equal(matching.length, 0);
      const listed = await listInstructions(host);
      assert.deepEqual(listed, [
        { name: "mcp", hasInstructions: true, summary: "Guide body." },
      ]);
      const full = await callInstructions(host, { server: "mcp" });
      assert.equal(resultText(full), "Guide body.");
    } finally {
      await host.close?.();
    }
  });

  it("rejects MCP tools with invalid JSON input schemas", async () => {
    const errors: unknown[] = [];
    const executors = await startMcpServers(
      {
        invalid: {
          command: [
            process.execPath,
            "--input-type=module",
            "-e",
            serverScript({ inputSchema: "invalid" }),
          ],
        },
      },
      { onError: (_name, error) => errors.push(error) },
    );
    assert.deepEqual(executors, []);
    assert.equal(errors.length, 1);
  });
});
