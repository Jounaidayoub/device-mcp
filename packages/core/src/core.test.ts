import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AuthFailedError,
  DeviceAccessError,
  DeviceNotFoundError,
  DeviceOfflineError,
  DeviceRegistry,
  DeviceUnavailableError,
  IdentityMismatchError,
  InMemoryDeviceConnection,
  InvalidWireError,
  ToolExecutionError,
  assertDeviceOwned,
  assertHelloIdentity,
  coreErrorToResult,
  createFakeDevice,
  errorResult,
  filterDevicesForOwner,
  isCoreError,
  isDeviceOwnedBy,
  isJsonObject,
  listDevices,
  parseDeviceInfo,
  parseProtocolMessage,
  parseToolCallInput,
  parseToolCallResult,
  routeToolCall,
  textResult,
  toCoreError,
  type DeviceInfo,
  type Tool,
} from "./index.js";

const owner = "sub-owner";
const other = "sub-other";
const UID = "123e4567-e89b-12d3-a456-426614174000";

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

function echoTool(): Tool {
  return {
    name: "read",
    description: "Read a file",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    async execute(toolCallId, params) {
      return textResult(JSON.stringify({ toolCallId, params }));
    },
  };
}

describe("Tool interface", () => {
  it("describes name/description/parameters and executes by id", async () => {
    const tool = echoTool();
    assert.equal(tool.name, "read");
    assert.equal(tool.parameters.type, "object");
    const result = await tool.execute(UID, { path: "a.txt" });
    const body = JSON.parse(
      (result.content[0] as { text: string }).text,
    ) as { toolCallId: string; params: { path: string } };
    assert.equal(body.toolCallId, UID);
    assert.equal(body.params.path, "a.txt");
  });

  it("isJsonObject accepts JSON objects only", () => {
    assert.equal(isJsonObject({ a: [1, null, "x"] }), true);
    assert.equal(isJsonObject({}), true);
    assert.equal(isJsonObject([]), false);
    assert.equal(isJsonObject(null), false);
    assert.equal(isJsonObject("x"), false);
  });
});

describe("ToolCallInput / ToolCallResult wire validation", () => {
  it("parses a valid call", () => {
    const parsed = parseToolCallInput({
      id: UID,
      name: "read",
      arguments: { path: "a.txt" },
    });
    assert.equal(parsed.name, "read");
    assert.deepEqual(parsed.arguments, { path: "a.txt" });
  });

  it("rejects bad uuid, unknown tool, non-JSON arguments with InvalidWireError", () => {
    const bad: unknown[] = [
      { id: "nope", name: "read", arguments: {} },
      { id: UID, name: "grep", arguments: {} },
      { id: UID, name: "read", arguments: [] },
      { id: UID, name: "read", arguments: { bad: undefined } },
      { id: UID, name: "read" },
    ];
    for (const value of bad) {
      assert.throws(
        () => parseToolCallInput(value),
        (error: unknown) =>
          error instanceof InvalidWireError && error.kind === "invalid_wire",
      );
    }
  });

  it("passes tool arguments through untouched", () => {
    const parsed = parseToolCallInput({
      id: UID,
      name: "write",
      arguments: { path: "a", anything: [1, 2, 3], nested: { ok: true } },
    });
    assert.deepEqual(parsed.arguments, {
      path: "a",
      anything: [1, 2, 3],
      nested: { ok: true },
    });
  });

  it("round-trips text/image results and helpers", () => {
    assert.deepEqual(textResult("hi"), {
      content: [{ type: "text", text: "hi" }],
    });
    assert.equal(errorResult("boom").isError, true);
    const parsed = parseToolCallResult({
      content: [{ type: "image", data: "AA==", mimeType: "image/png" }],
      structuredContent: { exit_code: 0 },
      isError: false,
    });
    assert.equal(parsed.content[0]?.type, "image");
    assert.deepEqual(parsed.structuredContent, { exit_code: 0 });
    assert.throws(
      () => parseToolCallResult({ content: [{ type: "x" }] }),
      InvalidWireError,
    );
  });
});

describe("DeviceInfo + protocol messages", () => {
  it("parses DeviceInfo and rejects missing ownerId", () => {
    parseDeviceInfo(info());
    assert.throws(() => parseDeviceInfo({ id: "x", name: "n", platform: "linux", tools: [] }), InvalidWireError);
  });

  it("parses all four protocol messages, rejects unknown type", () => {
    assert.equal(parseProtocolMessage({ type: "hello", info: info() }).type, "hello");
    const call = parseProtocolMessage({
      type: "call",
      call: { id: UID, name: "bash", arguments: { command: "echo hi" } },
    });
    assert.equal(call.type, "call");
    const result = parseProtocolMessage({
      type: "result",
      id: UID,
      result: textResult("hi"),
    });
    assert.equal(result.type, "result");
    assert.equal(parseProtocolMessage({ type: "cancel", id: "x" }).type, "cancel");
    assert.throws(() => parseProtocolMessage({ type: "bye" }), InvalidWireError);
    assert.throws(() => parseProtocolMessage({ type: "hello", info: {} }), InvalidWireError);
  });

  it("assertHelloIdentity rejects mismatched device id", () => {
    const hello = {
      type: "hello" as const,
      info: info({ id: "dev-1" }),
    };
    assertHelloIdentity(hello, "dev-1");
    assert.throws(
      () => assertHelloIdentity(hello, "other-device"),
      (error: unknown) =>
        error instanceof IdentityMismatchError &&
        error.kind === "identity_mismatch" &&
        error.expectedDeviceId === "other-device" &&
        error.actualDeviceId === "dev-1",
    );
  });
});

describe("owner filter + registry", () => {
  it("filters by ownerId == sub only", () => {
    const a = createFakeDevice(info({ id: "a", ownerId: owner }));
    const b = createFakeDevice(info({ id: "b", ownerId: other }));
    assert.equal(isDeviceOwnedBy(a.record.info, owner), true);
    assert.equal(isDeviceOwnedBy(b.record.info, owner), false);
    assert.equal(filterDevicesForOwner([a.record, b.record], owner).length, 1);
    assert.throws(
      () => assertDeviceOwned(b.record.info, owner),
      (error: unknown) =>
        error instanceof DeviceAccessError &&
        error instanceof AuthFailedError &&
        error.kind === "auth_failed",
    );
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
    assert.throws(
      () => registry.require("missing"),
      (error: unknown) =>
        error instanceof DeviceNotFoundError &&
        error instanceof DeviceUnavailableError &&
        error.kind === "device_unavailable",
    );
    assert.deepEqual(
      registry.listForOwner(owner).map((d) => d.info.id),
      ["a"],
    );
    assert.equal(registry.unregister("a"), true);
    assert.equal(registry.unregister("a"), false);
  });
});

describe("InMemoryDeviceConnection fake", () => {
  it("describe returns info; call records + echoes by default", async () => {
    const { connection } = createFakeDevice(info());
    assert.deepEqual(await connection.describe(), info());
    const result = await connection.call({
      id: UID,
      name: "read",
      arguments: { path: "a.txt" },
    });
    assert.match((result.content[0] as { text: string }).text, /read/);
    assert.equal(connection.calls.length, 1);
  });

  it("dispatches to custom handler with args", async () => {
    const { connection } = createFakeDevice(info(), {
      bash: async (_input, args) => textResult(`ran:${args.command}`),
    });
    const result = await connection.call({
      id: UID,
      name: "bash",
      arguments: { command: "echo ok" },
    });
    assert.equal((result.content[0] as { text: string }).text, "ran:echo ok");
  });

  it("throws explicit DeviceOfflineError when offline", async () => {
    const { connection } = createFakeDevice(info());
    connection.setOnline(false);
    await assert.rejects(
      connection.describe(),
      (error: unknown) =>
        error instanceof DeviceOfflineError && error.kind === "device_offline",
    );
    await assert.rejects(
      connection.call({ id: UID, name: "read", arguments: { path: "a" } }),
      DeviceOfflineError,
    );
  });

  it("rejects bad wire input with InvalidWireError", async () => {
    const { connection } = createFakeDevice(info());
    await assert.rejects(
      connection.call({ id: "not-a-uuid", name: "read", arguments: {} } as never),
      InvalidWireError,
    );
  });

  it("records cancels", () => {
    const conn = new InMemoryDeviceConnection(info());
    conn.cancel("call-1");
    assert.deepEqual(conn.cancels, ["call-1"]);
  });
});

describe("error union", () => {
  it("isCoreError classifies union members only", () => {
    assert.equal(isCoreError(new DeviceOfflineError("d")), true);
    assert.equal(isCoreError(new InvalidWireError("x")), true);
    assert.equal(isCoreError(new Error("plain")), false);
    assert.equal(isCoreError("throw string"), false);
  });

  it("toCoreError passes CoreError through and wraps unknown as ToolExecutionError", () => {
    const offline = new DeviceOfflineError("d1");
    assert.equal(toCoreError(offline, { toolCallId: UID, toolName: "read" }), offline);
    const wrapped = toCoreError(new Error("boom"), {
      toolCallId: UID,
      toolName: "read",
    });
    assert.equal(wrapped instanceof ToolExecutionError, true);
    assert.equal(wrapped.kind, "tool_execution");
  });

  it("coreErrorToResult renders isError text", () => {
    const result = coreErrorToResult(new DeviceOfflineError("d1"));
    assert.equal(result.isError, true);
    assert.match((result.content[0] as { text: string }).text, /d1/);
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
    assert.deepEqual(await listDevices(registry, owner), [
      { id: "a", name: "laptop", platform: "linux", online: true },
      { id: "b", name: "laptop", platform: "linux", online: false },
    ]);
    assert.deepEqual(await listDevices(registry, other), []);
  });

  it("routeToolCall checks owner, passes args through, calls connection", async () => {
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
  });

  it("routeToolCall maps failures to explicit error types", async () => {
    const registry = new DeviceRegistry();
    const { record, connection } = createFakeDevice(info({ id: "a" }));
    registry.register(record);

    await assert.rejects(
      routeToolCall({ registry, sub: other, deviceId: "a", name: "read", args: { path: "x" } }),
      (error: unknown) =>
        error instanceof DeviceAccessError && error instanceof AuthFailedError,
    );
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "missing", name: "read", args: { path: "x" } }),
      (error: unknown) =>
        error instanceof DeviceNotFoundError && error instanceof DeviceUnavailableError,
    );
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "a", name: "read", args: [] }),
      (error: unknown) => error instanceof InvalidWireError,
    );

    connection.setOnline(false);
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "a", name: "read", args: { path: "x" } }),
      (error: unknown) => error instanceof DeviceOfflineError,
    );
  });

  it("routeToolCall wraps unknown connection failures as ToolExecutionError", async () => {
    const registry = new DeviceRegistry();
    const broken: import("./index.js").DeviceConnection = {
      async describe() {
        return info({ id: "a" });
      },
      async call() {
        throw new Error("socket reset");
      },
    };
    registry.register({ info: info({ id: "a" }), connection: broken });
    await assert.rejects(
      routeToolCall({ registry, sub: owner, deviceId: "a", name: "bash", args: { command: "ls" } }),
      (error: unknown) =>
        error instanceof ToolExecutionError && error.kind === "tool_execution",
    );
  });
});
