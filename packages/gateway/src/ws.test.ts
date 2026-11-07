import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import {
  DeviceRegistry,
  routeToolCall,
  type DeviceInfo,
} from "@device-mcp/core";
import { createDeviceHost } from "@device-mcp/host";
import { startWsGatewayServer, WsClient } from "@device-mcp/transport";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  const first = result.content[0];
  assert.equal(first?.type, "text");
  return first?.text ?? "";
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "device-gateway-ws-"));
  const file = join(dir, "hello.txt");
  writeFileSync(file, "from ws host\n");
  const host = createDeviceHost({ id: "ws-dev", ownerId: "alice", cwd: dir });
  return { dir, file, host };
}

describe("gateway WS device channel (transport behind DeviceConnection seam)", () => {
  it("hello + routeToolCall bash/read round-trip over WS", async () => {
    const { file, host } = setup();
    const registry = new DeviceRegistry();
    let gateway!: Awaited<ReturnType<typeof startWsGatewayServer>>;
    gateway = await startWsGatewayServer({
      port: 0,
      onHello: (info: DeviceInfo) => {
        registry.register({ info, connection: gateway.connectionFor(info.id) });
      },
    });
    const client = new WsClient(host, {
      url: gateway.url,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });
    try {
      await client.connect();
      await waitFor(() => gateway.has("ws-dev"));
      const bash = await routeToolCall({
        registry,
        sub: "alice",
        deviceId: "ws-dev",
        name: "bash",
        args: { command: "echo ws-through-gateway" },
      });
      assert.match(textOf(bash), /ws-through-gateway/);
      const read = await routeToolCall({
        registry,
        sub: "alice",
        deviceId: "ws-dev",
        name: "read",
        args: { path: file },
      });
      assert.match(textOf(read), /from ws host/);
    } finally {
      await client.close();
      await gateway.close();
    }
  });

  it("MCP POST /mcp reaches WS-connected host device", async () => {
    const { host } = setup();
    const transport = await startWsGatewayServer({ port: 0 });
    const registry = new DeviceRegistry();
    const mcpApp = createApp(registry, { authStub: true });
    const client = new WsClient(host, {
      url: transport.url,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });
    try {
      await client.connect();
      await waitFor(() => transport.has("ws-dev"));
      registry.register({ info: host.info, connection: transport.connectionFor("ws-dev") });
      const response = await mcpApp.request("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": "bash",
          "x-sub": "alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "bash",
            arguments: { device: "ws-dev", command: "echo mcp-over-ws" },
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        result?: { content?: { text?: string }[] };
      };
      assert.match(body.result?.content?.[0]?.text ?? "", /mcp-over-ws/);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("mounted upgrade at /ws accepts WS client hello", async () => {
    const { host } = setup();
    const registry = new DeviceRegistry();
    const app = createApp(registry, { authStub: true });
    const server = serve({ fetch: app.fetch, port: 0 });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address() as { port: number };
    let gateway!: Awaited<ReturnType<typeof startWsGatewayServer>>;
    gateway = await startWsGatewayServer({
      httpServer: server as Server,
      path: "/ws",
      onHello: (info: DeviceInfo) => {
        registry.register({ info, connection: gateway.connectionFor(info.id) });
      },
    });
    const client = new WsClient(host, {
      url: `ws://127.0.0.1:${address.port}/ws`,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });
    try {
      await client.connect();
      await waitFor(() => gateway.has("ws-dev"));
      const result = await gateway.connectionFor("ws-dev").call({
        id: randomUUID(),
        name: "bash",
        arguments: { command: "echo mounted-ws" },
      });
      assert.match(textOf(result), /mounted-ws/);
    } finally {
      await client.close();
      await gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
