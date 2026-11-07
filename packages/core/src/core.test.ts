import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DeviceAccessError,
  DeviceNotFoundError,
  DeviceRegistry,
  InMemoryDeviceConnection,
  assertDeviceOwned,
  createFakeDevice,
  errorResult,
  filterDevicesForOwner,
  isDeviceOwnedBy,
  listDevices,
  makeTool,
  parseDeviceInfo,
  parseProtocolMessage,
  parseToolCallInput,
  parseToolCallResult,
  routeToolCall,
  textResult,
  validateToolArgs,
  type DeviceInfo,
} from "./index.js";

const owner = "sub-owner";
const other = "sub-other";

function info(over: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    id: "dev-1",
    name: "laptop",
    platform: "linux",
    tools: ["read", "bash", "edit", "write"],
    ownerId: owner,
    ...over,
  };
}

describe("ToolCallInput / ToolCallResult validation", () => {
  it("parses a valid call", () => {
    const parsed = parseToolCallInput({
      id: "123e4567-e89b-12d3-a456-426614174000",
      name: "read",
      arguments: { path: "a.txt" },
    });
    assert.equal(parsed.name, "read");
  });

  it("rejects bad uuid, unknown tool, non-object arguments", () => {
    assert.throws(() =>
      parseToolCallInput({ id: "nope", name: "read", arguments: {} }),
    );
    assert.throws(() =>
      parseToolCallInput({
        id: "123e4567-e89b-12d3-a456-426614174000",
        name: "grep",
        arguments: {},
      }),
    );
    assert.throws(() =>
      parseToolCallInput({
        id: "123e4567-e89b-12d3-a456-426614174000",
        name: "read",
        arguments: [],
      }),
    );
  });

  it("round-trips text/image results and helpers", () => {
    assert.deepEqual(textResult("hi"), {
      content: [{ type: "text", text: "hi" }],
    });
    assert.equal(errorResult("boom").isError, true);
    const parsed = parseToolCallResult({
      content: [{ type: "image", data: "AA==", mimeType: "image/png" }],
      isError: false,
    });
    assert.equal(parsed.content[0]?.type, "image");
    assert.throws(() => parseToolCallResult({ content: [{ type: "x" }] }));
  });
});

describe("per-tool argument schemas (cloned from Pi)", () => {
  it("read: path required, offset/limit optional ints >= 1", () => {
    assert.deepEqual(validateToolArgs("read", { path: "a" }), { path: "a" });
    validateToolArgs("read", { path: "a", offset: 3, limit: 10 });
    assert.throws(() => validateToolArgs("read", {}));
    assert.throws(() => validateToolArgs("read", { path: "a", offset: 0 }));
    assert.throws(() => validateToolArgs("read", { path: "a", limit: 1.5 }));
  });

  it("bash: command required non-empty, timeout positive", () => {
    validateToolArgs("bash", { command: "ls" });
    validateToolArgs("bash", { command: "ls", timeout: 5 });
    assert.throws(() => validateToolArgs("bash", { command: "" }));
    assert.throws(() => validateToolArgs("bash", { command: "ls", timeout: 0 }));
  });

  it("edit: edits[] with oldText/newText, at least one edit", () => {
    validateToolArgs("edit", {
      path: "a",
      edits: [{ oldText: "x", newText: "y" }],
    });
    assert.throws(() => validateToolArgs("edit", { path: "a", edits: [] }));
    assert.throws(() =>
      validateToolArgs("edit", { path: "a", edits: [{ oldText: "", newText: "y" }] }),
    );
    assert.throws(() => validateToolArgs("edit", { path: "a", edits: [{ oldText: "x" }] }));
  });

  it("write: path + content (content may be empty)", () => {
    validateToolArgs("write", { path: "a", content: "" });
    assert.throws(() => validateToolArgs("write", { path: "a" }));
  });

  it("makeTool validates params before handler runs", async () => {
    let ran = false;
    const tool = makeTool("read", async () => {
      ran = true;
      return textResult("ok");
    });
    await assert.rejects(tool.execute("id-1", { path: "" }));
    assert.equal(ran, false);
    const result = await tool.execute("id-1", { path: "a.txt" });
    assert.equal(result.content[0]?.type, "text");
    assert.equal(tool.name, "read");
  });
});

describe("DeviceInfo + protocol messages", () => {
  it("parses DeviceInfo and rejects missing ownerId", () => {
    parseDeviceInfo(info());
    assert.throws(() => parseDeviceInfo({ id: "x", name: "n", platform: "linux", tools: [] }));
  });

  it("parses all four protocol messages, rejects unknown type", () => {
    const hello = parseProtocolMessage({ type: "hello", info: info() });
    assert.equal(hello.type, "hello");
    const call = parseProtocolMessage({
      type: "call",
      call: {
        id: "123e4567-e89b-12d3-a456-426614174000",
        name: "bash",
        arguments: { command: "echo hi" },
      },
    });
    assert.equal(call.type, "call");
    const result = parseProtocolMessage({
      type: "result",
      id: "123e4567-e89b-12d3-a456-426614174000",
      result: textResult("hi"),
    });
    assert.equal(result.type, "result");
    const cancel = parseProtocolMessage({ type: "cancel", id: "x" });
    assert.equal(cancel.type, "cancel");
    assert.throws(() => parseProtocolMessage({ type: "bye" }));
    assert.throws(() => parseProtocolMessage({ type: "hello", info: {} }));
  });
});

describe("owner filter + registry", () => {
  it("filters by ownerId == sub only", () => {
    const a = createFakeDevice(info({ id: "a", ownerId: owner }));
    const b = createFakeDevice(info({ id: "b", ownerId: other }));
    assert.equal(isDeviceOwnedBy(a.record.info, owner), true);
    assert.equal(isDeviceOwnedBy(b.record.info, owner), false);
    assert.equal(filterDevicesForOwner([a.record, b.record], owner).length, 1);
    assert.throws(() => assertDeviceOwned(b.record.info, owner), DeviceAccessError);
    assertDeviceOwned(a.record.info, owner);
  });

  it("registry register/get/require/listForOwner/unregister", () => {
    const registry = new DeviceRegistry();
    const a = createFakeDevice(info({ id: "a", ownerId: owner }));
    const b = createFakeDevice(info({ id: "b", ownerId: other }));
    registry.register(a.record);
    registry.register(b.record);
    assert.equal(registry.size, 2);
    assert.equal(registry.get("a")?.info.id, "a");
    assert.throws(() => registry.require("missing"), DeviceNotFoundError);
    assert.deepEqual(
      registry.listForOwner(owner).map((d) => d.info.id),
      ["a"],
    );
    assert.equal(registry.unregister("a"), true);
    assert.equal(registry.unregister("a"), false);
  });
});

describe("InMemoryDeviceConnection fake", () => {
  it("describe returns info; call validates + records + echoes by default", async () => {
    const { connection } = createFakeDevice(info());
    assert.deepEqual(await connection.describe(), info());
    const result = await connection.call({
      id: "123e4567-e89b-12d3-a456-426614174000",
      name: "read",
      arguments: { path: "a.txt" },
    });
    assert.match(
      (result.content[0] as { text: string }).text,
      /read/,
    );
    assert.equal(connection.calls.length, 1);
  });

  it("dispatches to custom handler with validated args", async () => {
    const { connection } = createFakeDevice(info(), {
      bash: async (_input, args) => textResult(`ran:${args.command}`),
    });
    const result = await connection.call({
      id: "123e4567-e89b-12d3-a456-426614174000",
      name: "bash",
      arguments: { command: "echo ok" },
    });
    assert.equal((result.content[0] as { text: string }).text, "ran:echo ok");
  });

  it("rejects invalid tool args and fails when offline", async () => {
    const { connection } = createFakeDevice(info());
    await assert.rejects(
      connection.call({
        id: "123e4567-e89b-12d3-a456-426614174000",
        name: "write",
        arguments: { path: "a" },
      }),
    );
    connection.setOnline(false);
    await assert.rejects(connection.describe(), /offline/);
    await assert.rejects(
      connection.call({
        id: "123e4567-e89b-12d3-a456-426614174000",
        name: "read",
        arguments: { path: "a" },
      }),
      /offline/,
    );
  });

  it("records cancels", () => {
    const conn = new InMemoryDeviceConnection(info());
    conn.cancel("call-1");
    assert.deepEqual(conn.cancels, ["call-1"]);
  });
});

describe("routing: listDevices + routeToolCall", () => {
  it("listDevices probes online via describe()", async () => {
    const registry = new DeviceRegistry();
    const a = createFakeDevice(info({ id: "a" }));
    const b = createFakeDevice(info({ id: "b" }));
    b.connection.setOnline(false);
    registry.register(a.record);
    registry.register(b.record);
    const listed = await listDevices(registry, owner);
    assert.deepEqual(listed, [
      { id: "a", name: "laptop", platform: "linux", online: true },
      { id: "b", name: "laptop", platform: "linux", online: false },
    ]);

    assert.deepEqual(await listDevices(registry, other), []);
  });

  it("routeToolCall checks owner, validates args, calls connection", async () => {
    const registry = new DeviceRegistry();
    const { record, connection } = createFakeDevice(info({ id: "a" }), {
      read: async (_input, args) => textResult(`file:${args.path}`),
    });
    registry.register(record);

    const result = await routeToolCall({
      registry,
      sub: owner,
      deviceId: "a",
      name: "read",
      args: { path: "x.txt" },
    });
    assert.equal((result.content[0] as { text: string }).text, "file:x.txt");
    assert.equal(connection.calls.length, 1);

    assert.match(connection.calls[0]!.id, /^[0-9a-f-]{36}$/i);

    await assert.rejects(
      routeToolCall({ registry, sub: other, deviceId: "a", name: "read", args: { path: "x" } }),
      DeviceAccessError,
    );
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "missing", name: "read", args: { path: "x" } }),
      DeviceNotFoundError,
    );
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "a", name: "read", args: {} }),
    );
  });
});
