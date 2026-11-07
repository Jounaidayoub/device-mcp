import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { DeviceOfflineError, InMemoryDeviceConnection } from "@device-mcp/core";
import { createDeviceHost } from "@device-mcp/host";
import {
  HttpDeviceConnection,
  startDeviceHttpServer,
  startDeviceWsServer,
  startWsGatewayServer,
  WsClient,
  WsDeviceConnection,
} from "./index.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "device-transport-test-"));
  const file = join(dir, "hello.txt");
  writeFileSync(file, "line one\nline two\n");
  const host = createDeviceHost({ id: "dev-1", ownerId: "owner-1", cwd: dir });
  return { dir, file, host };
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  const first = result.content[0];
  assert.equal(first?.type, "text");
  return first?.text ?? "";
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("InMemory fixture", () => {
  it("describe + call round-trip", async () => {
    const { host } = setup();
    const memory = new InMemoryDeviceConnection(host.info);
    assert.equal((await memory.describe()).id, "dev-1");
    const result = await memory.call({ id: randomUUID(), name: "bash", arguments: { command: "echo in-memory" } });
    assert.match(textOf(result), /in-memory/);
  });
});

describe("HTTP loopback", () => {
  it("GET /info + POST /tools/bash + read round-trip", async () => {
    const { file, host } = setup();
    const server = await startDeviceHttpServer(host, { port: 0 });
    try {
      const connection = new HttpDeviceConnection({ url: server.url, deviceId: "dev-1" });
      assert.equal((await connection.describe()).id, "dev-1");
      const bash = await connection.call({ id: randomUUID(), name: "bash", arguments: { command: "echo http-bash" } });
      assert.match(textOf(bash), /http-bash/);
      const read = await connection.call({ id: randomUUID(), name: "read", arguments: { path: file } });
      assert.match(textOf(read), /line one/);
    } finally {
      await server.close();
    }
  });

  it("maps unreachable server to DeviceOfflineError", async () => {
    const connection = new HttpDeviceConnection({ url: "http://127.0.0.1:1", deviceId: "dev-1", timeoutMs: 1000 });
    await assert.rejects(
      connection.describe(),
      (error: unknown) => error instanceof DeviceOfflineError && error.kind === "device_offline",
    );
  });
});

describe("WS loopback (gateway dials device server)", () => {
  it("hello + bash + read round-trip", async () => {
    const { file, host } = setup();
    const server = await startDeviceWsServer(host, { port: 0 });
    const connection = new WsDeviceConnection({ url: server.url, deviceId: "dev-1" });
    try {
      assert.equal((await connection.describe()).id, "dev-1");
      const bash = await connection.call({ id: randomUUID(), name: "bash", arguments: { command: "echo ws-bash" } });
      assert.match(textOf(bash), /ws-bash/);
      const read = await connection.call({ id: randomUUID(), name: "read", arguments: { path: file } });
      assert.match(textOf(read), /line two/);
    } finally {
      connection.close();
      await server.close();
    }
  });

  it("maps unreachable server to DeviceOfflineError", async () => {
    const connection = new WsDeviceConnection({ url: "ws://127.0.0.1:1", deviceId: "dev-1", timeoutMs: 1000 });
    await assert.rejects(
      connection.call({ id: randomUUID(), name: "bash", arguments: { command: "echo hi" } }),
      (error: unknown) => error instanceof DeviceOfflineError,
    );
  });
});

describe("WS outbound loopback (device dials gateway server)", () => {
  it("WsClient hello + gateway connectionFor bash round-trip", async () => {
    const { host } = setup();
    const gateway = await startWsGatewayServer({ port: 0 });
    const client = new WsClient(host, { url: gateway.url, reconnectBaseMs: 50, reconnectMaxMs: 200 });
    try {
      await client.connect();
      await waitFor(() => gateway.has("dev-1"));
      const connection = gateway.connectionFor("dev-1");
      assert.equal((await connection.describe()).id, "dev-1");
      const result = await connection.call({ id: randomUUID(), name: "bash", arguments: { command: "echo outbound-bash" } });
      assert.match(textOf(result), /outbound-bash/);
    } finally {
      await client.close();
      await gateway.close();
    }
  });

  it("offline gateway connection maps to DeviceOfflineError", async () => {
    const gateway = await startWsGatewayServer({ port: 0 });
    try {
      const connection = gateway.connectionFor("missing");
      await assert.rejects(
        connection.call({ id: randomUUID(), name: "bash", arguments: { command: "echo hi" } }),
        (error: unknown) => error instanceof DeviceOfflineError,
      );
    } finally {
      await gateway.close();
    }
  });

  it("cancel aborts an in-flight call", async () => {
    const { host } = setup();
    const gateway = await startWsGatewayServer({ port: 0 });
    const client = new WsClient(host, { url: gateway.url, reconnectBaseMs: 50 });
    try {
      await client.connect();
      await waitFor(() => gateway.has("dev-1"));
      const connection = gateway.connectionFor("dev-1");
      const id = randomUUID();
      const pending = connection.call({ id, name: "bash", arguments: { command: "sleep 5" } });
      connection.cancel?.(id);
      await assert.rejects(pending, (error: unknown) => error instanceof DeviceOfflineError);
    } finally {
      await client.close();
      await gateway.close();
    }
  });
});
