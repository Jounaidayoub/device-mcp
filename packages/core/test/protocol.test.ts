import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DeviceAuthRejectedError,
  DeviceIdentityMismatchError,
  DeviceOfflineError,
  InvalidWireError,
  ToolExecutionError,
  ToolNotFoundError,
  coreErrorToResult,
  deviceInfoSchema,
  isCoreError,
  isProtocolMessage,
  parseDeviceInfo,
  parseProtocolMessage,
  parseToolCallInput,
  parseToolCallResult,
  textResult,
  toCoreError,
} from "../dist/index.js";

describe("protocol round-trip", () => {
  it("round-trips hello", () => {
    const message = {
      type: "hello",
      info: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "host-a",
        platform: "linux",
        tools: [
          {
            name: "read",
            description: "read a file",
            inputSchema: { path: { type: "string" } },
          },
        ],
      },
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.equal(isProtocolMessage(message), true);
  });

  it("round-trips tools snapshot", () => {
    const message = {
      type: "tools",
      tools: [
        {
          name: "server_read",
          description: "read through a local mcp server",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      revision: 3,
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.equal(isProtocolMessage(message), true);
  });

  it("round-trips call", () => {
    const message = {
      type: "call",
      call: {
        id: "00000000-0000-4000-8000-000000000002",
        name: "bash",
        arguments: { command: "echo ok" },
      },
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.deepEqual(parseToolCallInput(message.call), message.call);
  });

  it("round-trips result", () => {
    const message = {
      type: "result",
      id: "00000000-0000-4000-8000-000000000002",
      result: {
        content: [{ type: "text", text: "ok" }],
        structuredContent: { exit_code: 0 },
        isError: false,
      },
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.deepEqual(
      parseToolCallResult(message.result),
      message.result,
    );
  });

  it("round-trips cancel", () => {
    const message = {
      type: "cancel",
      id: "00000000-0000-4000-8000-000000000002",
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
  });
});

describe("invalid wire", () => {
  it("rejects unknown type", () => {
    assert.throws(
      () => parseProtocolMessage({ type: "nope" }),
      InvalidWireError,
    );
    assert.equal(isProtocolMessage({ type: "nope" }), false);
  });

  it("rejects hello with invalid device info", () => {
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "hello",
          info: { id: "", name: "x", platform: "linux", tools: [] },
        }),
      InvalidWireError,
    );
  });

  it("rejects call with non-uuid id", () => {
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "call",
          call: { id: "not-a-uuid", name: "read", arguments: {} },
        }),
      InvalidWireError,
    );
  });

  it("rejects result with invalid content", () => {
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "result",
          id: "00000000-0000-4000-8000-000000000003",
          result: { content: [{ type: "video", text: "x" }] },
        }),
      InvalidWireError,
    );
  });

  it("rejects tools with invalid revision or tool definitions", () => {
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "tools",
          tools: [],
          revision: -1,
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "tools",
          tools: [],
          revision: 1.5,
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "tools",
          tools: [{ name: "", description: "bad", inputSchema: {} }],
          revision: 1,
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "tools",
          tools: [],
        }),
      InvalidWireError,
    );
  });

  it("rejects cancel without id and non-objects", () => {
    assert.throws(() => parseProtocolMessage({ type: "cancel" }), InvalidWireError);
    assert.throws(() => parseProtocolMessage(null), InvalidWireError);
    assert.throws(() => parseProtocolMessage("hello"), InvalidWireError);
  });
});

describe("error mapping", () => {
  it("preserves core errors", () => {
    const errors = [
      new DeviceAuthRejectedError("d1"),
      new DeviceIdentityMismatchError("exp", "act"),
      new DeviceOfflineError("d1"),
      new InvalidWireError("detail"),
      new ToolNotFoundError("missing"),
      new ToolExecutionError("id", "read", new Error("boom")),
    ];
    for (const error of errors) {
      assert.equal(isCoreError(error), true);
      assert.equal(
        toCoreError(error, { toolCallId: "id", toolName: "read" }),
        error,
      );
      const result = coreErrorToResult(error);
      assert.equal(result.isError, true);
      assert.equal(result.content[0]?.type, "text");
      assert.match(
        (result.content[0] as { type: "text"; text: string }).text,
        /.+/,
      );
    }
  });

  it("wraps unknown errors as tool execution", () => {
    assert.equal(isCoreError(new Error("boom")), false);
    const mapped = toCoreError(new Error("boom"), {
      toolCallId: "00000000-0000-4000-8000-000000000004",
      toolName: "bash",
    });
    assert.ok(mapped instanceof ToolExecutionError);
    assert.equal(mapped.kind, "tool_execution");
  });

  it("distinguishes core error kinds", () => {
    assert.equal(new DeviceAuthRejectedError("d").kind, "device_auth_rejected");
    assert.equal(new DeviceOfflineError("d").kind, "device_offline");
    assert.equal(new ToolNotFoundError("t").kind, "tool_not_found");
    assert.equal(new InvalidWireError("d").kind, "invalid_wire");
  });

  it("builds text results", () => {
    assert.deepEqual(textResult("hi"), {
      content: [{ type: "text", text: "hi" }],
    });
    assert.deepEqual(textResult("hi", { isError: true }), {
      content: [{ type: "text", text: "hi" }],
      isError: true,
    });
  });
});

describe("DeviceInfo", () => {
  it("has no owner field", () => {
    const parsed = parseDeviceInfo({
      id: "00000000-0000-4000-8000-000000000005",
      name: "host",
      platform: "linux",
      tools: [],
      ownerId: "user-1",
      owner: "user-1",
    });
    assert.deepEqual(Object.keys(parsed).sort(), [
      "id",
      "name",
      "platform",
      "tools",
    ]);
    assert.equal("ownerId" in parsed, false);
    assert.equal("owner" in parsed, false);
    const shape = deviceInfoSchema.shape;
    assert.equal("ownerId" in shape, false);
    assert.equal("owner" in shape, false);
  });
});
