import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolExecutionError, ToolNotFoundError } from "@device-mcp/core";
import type { ToolCallResult } from "@device-mcp/core";
import { createDeviceHost } from "../dist/index.js";
import type { DeviceHost } from "../dist/index.js";

function resultText(result: ToolCallResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

describe("Pi tools in a real temp dir", () => {
  let cwd = "";
  let host: DeviceHost;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-host-"));
    host = createDeviceHost({ id: crypto.randomUUID(), name: "host", cwd });
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("exposes read write edit bash", () => {
    const names = host.info.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ["bash", "edit", "read", "write"]);
    assert.equal(host.info.id.length > 0, true);
  });

  it("writes edits and reads a file", async () => {
    const written = await host.execute(
      {
        id: crypto.randomUUID(),
        name: "write",
        arguments: { path: "note.txt", content: "hello pi" },
      },
      undefined,
    );
    assert.equal(written.isError ?? false, false);
    assert.match(resultText(written), /Successfully wrote/);
    assert.equal(
      fs.readFileSync(path.join(cwd, "note.txt"), "utf8"),
      "hello pi",
    );
    const edited = await host.execute(
      {
        id: crypto.randomUUID(),
        name: "edit",
        arguments: {
          path: "note.txt",
          edits: [{ oldText: "hello", newText: "hello host" }],
        },
      },
      undefined,
    );
    assert.equal(edited.isError ?? false, false);
    const read = await host.execute(
      {
        id: crypto.randomUUID(),
        name: "read",
        arguments: { path: "note.txt" },
      },
      undefined,
    );
    assert.equal(resultText(read), "hello host pi");
  });

  it("runs bash commands in the temp dir", async () => {
    await host.execute(
      {
        id: crypto.randomUUID(),
        name: "write",
        arguments: { path: "data.txt", content: "bash-target" },
      },
      undefined,
    );
    const result = await host.execute(
      {
        id: crypto.randomUUID(),
        name: "bash",
        arguments: { command: "cat data.txt; echo ok" },
      },
      undefined,
    );
    assert.equal(result.isError ?? false, false);
    assert.match(resultText(result), /bash-target/);
    assert.match(resultText(result), /ok/);
  });

  it("separates tool-not-found from execution errors", async () => {
    await assert.rejects(
      () =>
        host.execute(
          { id: crypto.randomUUID(), name: "no_such_tool", arguments: {} },
          undefined,
        ),
      (error: unknown) => {
        assert.ok(error instanceof ToolNotFoundError);
        assert.equal(error.kind, "tool_not_found");
        return true;
      },
    );
    await assert.rejects(
      () =>
        host.execute(
          {
            id: crypto.randomUUID(),
            name: "read",
            arguments: { path: "missing.txt" },
          },
          undefined,
        ),
      (error: unknown) => {
        assert.ok(error instanceof ToolExecutionError);
        assert.equal(error.kind, "tool_execution");
        assert.equal(error.toolName, "read");
        return true;
      },
    );
    const failed = await host.execute(
      {
        id: crypto.randomUUID(),
        name: "bash",
        arguments: { command: "exit 7" },
      },
      undefined,
    );
    assert.equal(failed.isError, true);
    assert.match(resultText(failed), /code 7/);
  });

  it("spills oversized text output to a temp file and returns a preview", async () => {
    const limited = createDeviceHost({
      id: crypto.randomUUID(),
      name: "limited-host",
      cwd,
      maxInlineOutputBytes: 120,
    });
    const big = "A".repeat(500);
    const res = await limited.execute(
      { id: "big-call-1", name: "bash", arguments: { command: `printf '${big}'` } },
      undefined,
    );
    const text = resultText(res);
    assert.match(text, /Output truncated: 500 bytes total/);
    assert.match(text, /limited-host/);
    const match = text.match(/Full output saved to (\S+) on limited-host/);
    assert.ok(match?.[1], `expected saved path in: ${text}`);
    assert.equal(fs.readFileSync(match[1], "utf8"), big);
    fs.rmSync(match[1], { force: true });
  });

  it("spills into a configured spillDir and validates host options", async () => {
    const spillDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-spill-"));
    try {
      const limited = createDeviceHost({
        id: crypto.randomUUID(),
        name: "spill-host",
        cwd,
        maxInlineOutputBytes: 80,
        spillDir,
      });
      const big = "B".repeat(400);
      const res = await limited.execute(
        {
          id: "spill-call-1",
          name: "bash",
          arguments: { command: `printf '${big}'` },
        },
        undefined,
      );
      const text = resultText(res);
      assert.match(text, /Output truncated: 400 bytes total/);
      const match = text.match(/Full output saved to (\S+) on spill-host/);
      assert.ok(match?.[1], `expected saved path in: ${text}`);
      assert.equal(path.dirname(match[1]), spillDir);
      assert.equal(fs.readFileSync(match[1], "utf8"), big);
      fs.rmSync(match[1], { force: true });
    } finally {
      fs.rmSync(spillDir, { recursive: true, force: true });
    }

    assert.throws(() =>
      createDeviceHost({
        id: crypto.randomUUID(),
        name: "invalid-host",
        cwd,
        maxInlineOutputBytes: 0,
      }),
    );
    assert.throws(() =>
      createDeviceHost({
        id: crypto.randomUUID(),
        name: "invalid-host",
        cwd,
        spillDir: "   ",
      }),
    );
  });
});
