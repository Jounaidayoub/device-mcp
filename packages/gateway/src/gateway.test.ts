import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import { createApp } from "./app.js";

async function rpc(
  app: ReturnType<typeof createApp>,
  body: unknown,
  sub?: string,
) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(sub ? { "x-sub": sub } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as {
    result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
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

  it("initialize + ping", async () => {
    const app = createApp(new DeviceRegistry());
    const init = await rpc(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    assert.ok(init.result);
    const ping = await rpc(app, { jsonrpc: "2.0", id: 2, method: "ping" });
    assert.deepEqual(ping.result, {});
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

  it("owner check: other sub gets access error, missing device gets not-found", async () => {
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
    assert.equal(denied.error?.code, -32003);

    const missing = await rpc(
      app,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read", arguments: { device: "nope", path: "a" } } },
      "alice",
    );
    assert.equal(missing.error?.code, -32004);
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

  it("unknown tool / method are protocol errors", async () => {
    const app = createApp(new DeviceRegistry());
    const unknownTool = await rpc(app, {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "grep", arguments: {} },
    });
    assert.equal(unknownTool.error?.code, -32602);
    const unknownMethod = await rpc(app, { jsonrpc: "2.0", id: 2, method: "nope" });
    assert.equal(unknownMethod.error?.code, -32601);
  });

  it("GET /health ok, GET /ws is a 501 stub", async () => {
    const app = createApp(new DeviceRegistry());
    const health = await app.request("/health");
    assert.equal(health.status, 200);
    const ws = await app.request("/ws");
    assert.equal(ws.status, 501);
  });
});
