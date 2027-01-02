import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DEVICE_REVOKED_CLOSE_CODE,
  DeviceAuthRejectedError,
  DeviceIdentityMismatchError,
  DeviceOfflineError,
  INTERNAL_READ_SKILL_TOOL,
  InvalidWireError,
  MCP_INSTRUCTIONS_TOOL,
  RESERVED_HOST_TOOLS,
  ToolExecutionError,
  ToolNotFoundError,
  coreErrorToResult,
  deviceInfoSchema,
  isCoreError,
  jsonValueSchema,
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

  it("round-trips hostChanged", () => {
    const message = {
      type: "hostChanged",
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

  it("round-trips hostChanged with mcpServers", () => {
    const message = {
      type: "hostChanged",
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
          {
            name: "docs_search",
            description: "search docs",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        mcpServers: [
          {
            name: "docs",
            title: "Docs",
            description: "Documentation server",
            hasInstructions: true,
            instructionsSummary: "Use docs_search for API references.",
            tools: ["docs_search"],
          },
        ],
      },
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.equal(isProtocolMessage(message), true);
  });

  it("round-trips hello with mcpServers", () => {
    const message = {
      type: "hello",
      info: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "host-a",
        platform: "linux",
        tools: [],
        mcpServers: [
          {
            name: "empty",
            hasInstructions: false,
            tools: [],
          },
        ],
      },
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

  it("rejects hostChanged with invalid device info", () => {
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "hostChanged",
          info: { id: "x", name: "", platform: "linux", tools: [] },
        }),
      InvalidWireError,
    );
  });

  it("rejects hostChanged with invalid mcpServers", () => {
    const base = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "host-a",
      platform: "linux",
      tools: [],
    };
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "hostChanged",
          info: {
            ...base,
            mcpServers: [{ name: "", hasInstructions: false, tools: [] }],
          },
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "hostChanged",
          info: {
            ...base,
            mcpServers: [{ name: "docs", hasInstructions: "yes", tools: [] }],
          },
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseProtocolMessage({
          type: "hostChanged",
          info: {
            ...base,
            mcpServers: [{ name: "docs", hasInstructions: false, tools: [""] }],
          },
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

  it("rejects cancel without id and non-objects", () => {
    assert.throws(() => parseProtocolMessage({ type: "cancel" }), InvalidWireError);
    assert.throws(() => parseProtocolMessage(null), InvalidWireError);
    assert.throws(() => parseProtocolMessage("hello"), InvalidWireError);
  });

  it("rejects nested cyclic JSON values", () => {
    const objectCycle: Record<string, unknown> = {};
    objectCycle.nested = { back: objectCycle };
    const arrayCycle: unknown[] = [];
    arrayCycle.push({ nested: arrayCycle });

    assert.equal(jsonValueSchema.safeParse(objectCycle).success, false);
    assert.equal(jsonValueSchema.safeParse(arrayCycle).success, false);
    assert.equal(
      isProtocolMessage({
        type: "call",
        call: {
          id: "00000000-0000-4000-8000-000000000006",
          name: "read",
          arguments: objectCycle,
        },
      }),
      false,
    );
  });

  it("accepts shared acyclic JSON values", () => {
    const shared = { value: "ok" };
    const value = { first: shared, second: shared };

    assert.deepEqual(jsonValueSchema.parse(value), value);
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

  it("exports shared protocol constants and reserved host tool names", () => {
    assert.equal(DEVICE_REPLACED_CLOSE_CODE, 4000);
    assert.equal(DEVICE_REVOKED_CLOSE_CODE, 4001);
    assert.equal(MCP_INSTRUCTIONS_TOOL, "mcp_instructions");
    assert.equal(INTERNAL_READ_SKILL_TOOL, "__device_mcp_read_skill");
    assert.equal(RESERVED_HOST_TOOLS.has(MCP_INSTRUCTIONS_TOOL), true);
    assert.equal(RESERVED_HOST_TOOLS.has(INTERNAL_READ_SKILL_TOOL), true);
  });

  it("parses DeviceInfo with skills and preserves extra frontmatter fields", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const message = {
      type: "hello",
      info: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "host-a",
        platform: "linux",
        tools: [],
        skills: [
          {
            name: "code-review",
            description: "Review code changes carefully.",
            frontmatter: {
              name: "code-review",
              description: "Review code changes carefully.",
              license: "MIT",
              metadata: { version: "1.0" },
            },
            baseDir: "/home/user/.config/device-mcp/skills/code-review",
            files: [
              { path: "SKILL.md", size: 120, digest },
              { path: "references/checklist.md", size: 48, digest },
            ],
          },
        ],
      },
    };
    const parsed = parseProtocolMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(parsed, message);
    assert.equal(isProtocolMessage(message), true);
  });

  it("rejects DeviceInfo skills with invalid digest or empty files list", () => {
    const base = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "host-a",
      platform: "linux",
      tools: [],
    };
    const validSkill = {
      name: "code-review",
      description: "Review code.",
      frontmatter: { name: "code-review", description: "Review code." },
      baseDir: "/skills/code-review",
      files: [{ path: "SKILL.md", size: 10, digest: `sha256:${"b".repeat(64)}` }],
    };
    assert.throws(
      () =>
        parseDeviceInfo({
          ...base,
          skills: [{ ...validSkill, files: [] }],
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseDeviceInfo({
          ...base,
          skills: [
            {
              ...validSkill,
              files: [{ path: "SKILL.md", size: 10, digest: "md5:1234" }],
            },
          ],
        }),
      InvalidWireError,
    );
    assert.throws(
      () =>
        parseDeviceInfo({
          ...base,
          skills: [
            {
              ...validSkill,
              files: [{ path: "SKILL.md", size: -1, digest: `sha256:${"b".repeat(64)}` }],
            },
          ],
        }),
      InvalidWireError,
    );
  });
});
