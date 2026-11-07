import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  createDeviceHost,
  createHostConnection,
  mapAgentResult,
} from "./index.js";

const UID = "123e4567-e89b-12d3-a456-426614174000";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "device-host-test-"));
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

describe("DeviceHost over Pi createCodingTools", () => {
  it("loads read/bash/edit/write from Pi", () => {
    const { host } = setup();
    assert.deepEqual([...host.toolNames].sort(), ["bash", "edit", "read", "write"]);
    assert.deepEqual(host.info.tools, ["read", "bash", "edit", "write"]);
  });

  it("describe returns DeviceInfo", async () => {
    const { host } = setup();
    const info = await host.describe();
    assert.equal(info.id, "dev-1");
    assert.equal(info.ownerId, "owner-1");
    assert.equal(info.platform, process.platform);
  });

  it("defaults cwd to OS home when not given", async () => {
    const host = createDeviceHost({ id: "dev-2", ownerId: "owner-1" });
    const result = await host.execute({
      id: UID,
      name: "bash",
      arguments: { command: "pwd" },
    });
    assert.match(textOf(result), new RegExp(homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("read executes via Pi", async () => {
    const { file, host } = setup();
    const result = await host.execute({
      id: UID,
      name: "read",
      arguments: { path: file },
    });
    assert.match(textOf(result), /line one/);
  });

  it("write + read round-trip via Pi", async () => {
    const { dir, host } = setup();
    const target = join(dir, "new.txt");
    await host.execute({ id: UID, name: "write", arguments: { path: target, content: "abc" } });
    assert.equal(readFileSync(target, "utf8"), "abc");
  });

  it("edit executes via Pi", async () => {
    const { file, host } = setup();
    await host.execute({
      id: UID,
      name: "edit",
      arguments: { path: file, edits: [{ oldText: "line two", newText: "line 2" }] },
    });
    assert.equal(readFileSync(file, "utf8"), "line one\nline 2\n");
  });

  it("bash captures output and keeps non-zero exit as isError", async () => {
    const { host } = setup();
    const ok = await host.execute({
      id: UID,
      name: "bash",
      arguments: { command: "echo hello-bash" },
    });
    assert.match(textOf(ok), /hello-bash/);
    assert.notEqual(ok.isError, true);

    const failing = await host.execute({
      id: UID,
      name: "bash",
      arguments: { command: "exit 3" },
    });
    assert.equal(failing.isError, true);
  });

  it("throws for unknown tool", async () => {
    const { host } = setup();
    await assert.rejects(
      host.execute({ id: UID, name: "grep" as never, arguments: {} }),
      /Unknown tool/,
    );
  });

  it("Pi validation errors propagate from host", async () => {
    const { host } = setup();
    await assert.rejects(
      host.execute({ id: UID, name: "read", arguments: {} }),
    );
  });

  it("createHostConnection adapts host behind DeviceConnection", async () => {
    const { file, host } = setup();
    const connection = createHostConnection(host);
    assert.equal((await connection.describe()).id, "dev-1");
    const result = await connection.call({
      id: UID,
      name: "read",
      arguments: { path: file },
    });
    assert.match(textOf(result), /line one/);
  });
});

describe("mapAgentResult", () => {
  it("keeps content, structuredContent and isError", () => {
    const mapped = mapAgentResult({
      content: [{ type: "text", text: "hi" }],
      details: { ignored: true },
      structuredContent: { exit_code: 0 },
      isError: false,
    } as never);
    assert.deepEqual(mapped, {
      content: [{ type: "text", text: "hi" }],
      structuredContent: { exit_code: 0 },
      isError: false,
    });
  });

  it("drops non-object structuredContent", () => {
    const mapped = mapAgentResult({
      content: [{ type: "text", text: "hi" }],
      details: undefined,
      structuredContent: "nope",
    } as never);
    assert.equal(mapped.structuredContent, undefined);
    assert.equal(mapped.isError, undefined);
  });
});
