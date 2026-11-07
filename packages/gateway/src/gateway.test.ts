import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { createApp } from "./app.js";

const PROTO = "2026-07-28";

function envelope(params: Record<string, unknown> = {}) {
  return {
    ...params,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTO,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
}

async function rpc(
  app: ReturnType<typeof createApp>,
  body: Record<string, unknown>,
  sub?: string,
) {
  const method = body.method;
  const request =
    method === "initialize"
      ? body
      : {
          ...body,
          params: envelope(
            (body.params as Record<string, unknown> | undefined) ?? {},
          ),
        };
  const toolName = (body.params as Record<string, unknown> | undefined)?.name;
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "MCP-Protocol-Version": PROTO,
      ...(typeof method === "string" ? { "Mcp-Method": method } : {}),
      ...(typeof toolName === "string" ? { "Mcp-Name": toolName } : {}),
      ...(sub ? { "x-sub": sub } : {}),
    },
    body: JSON.stringify(request),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as {
    result?: {
      tools?: { name: string }[];
      serverInfo?: { name: string };
      content?: { text: string }[];
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
}

describe("gateway MCP shell", () => {
  it("tools/list exposes list_devices + 4 device tools", async () => {
    const app = createApp(new DeviceRegistry());
    const res = await rpc(app, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.deepEqual(
      res.result?.tools?.map((t) => t.name),
      ["list_devices", "read", "bash", "edit", "write"],
    );
  });

  it("unknown method is a protocol error", async () => {
    const app = createApp(new DeviceRegistry());
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "nope",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "nope",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTO,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: { code: number } };
    assert.equal(body.error?.code, -32601);
  });

  it("list_devices returns only owned devices", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "mine", name: "mine", platform: "linux",
        tools: ["read"], ownerId: "alice",
      }).record,
    );
    registry.register(
      createFakeDevice({
        id: "theirs", name: "theirs", platform: "linux",
        tools: ["read"], ownerId: "bob",
      }).record,
    );
    const app = createApp(registry);
    const res = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_devices", arguments: {} } },
      "alice",
    );
    const text = res.result?.content?.[0]?.text ?? "";
    assert.match(text, /mine/);
    assert.doesNotMatch(text, /theirs/);
  });

  it("tools/call read routes via DeviceConnection", async () => {
    const registry = new DeviceRegistry();
    const { record } = createFakeDevice(
      { id: "d1", name: "d1", platform: "linux", tools: ["read", "bash", "edit", "write"], ownerId: "alice" },
      { read: async (_i, args) => ({ content: [{ type: "text" as const, text: `file:${args.path}` }] }) },
    );
    registry.register(record);
    const app = createApp(registry);
    const res = await rpc(
      app,
      {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "read", arguments: { device: "d1", path: "a.txt" } },
      },
      "alice",
    );
    assert.equal(res.result?.content?.[0]?.text, "file:a.txt");
  });

  it("owner check: other sub and missing device surface as tool errors", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "d1", name: "d1", platform: "linux", tools: ["read"], ownerId: "alice",
      }).record,
    );
    const app = createApp(registry);
    const denied = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { device: "d1", path: "a" } } },
      "bob",
    );
    assert.equal(denied.result?.isError, true);
    assert.match(denied.result?.content?.[0]?.text ?? "", /d1/);

    const missing = await rpc(
      app,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read", arguments: { device: "nope", path: "a" } } },
      "alice",
    );
    assert.equal(missing.result?.isError, true);
    assert.match(missing.result?.content?.[0]?.text ?? "", /nope/);
  });

  it("tool args pass through to the device for host-side validation", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "d1", name: "d1", platform: "linux", tools: ["read"], ownerId: "alice",
      }).record,
    );
    const app = createApp(registry);
    const res = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { device: "d1" } } },
      "alice",
    );
    assert.equal(res.error, undefined);
    assert.notEqual(res.result?.isError, true);
    assert.match(res.result?.content?.[0]?.text ?? "", /read/);
  });

  it("unknown tool is a protocol error", async () => {
    const app = createApp(new DeviceRegistry());
    const unknownTool = await rpc(app, {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "grep", arguments: {} },
    });
    assert.equal(unknownTool.error?.code, -32602);
  });

  it("GET /health ok, GET /ws is a 501 stub", async () => {
    const app = createApp(new DeviceRegistry());
    const health = await app.request("/health");
    assert.equal(health.status, 200);
    const ws = await app.request("/ws");
    assert.equal(ws.status, 501);
  });
});
