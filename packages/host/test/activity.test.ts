import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  createFileHistory,
  createHostActivity,
  redactText,
  redactValue,
} from "../dist/activity/index.js";
import type {
  HostActivityEvent,
  OperationalActivity,
} from "../dist/activity/index.js";

describe("host activity capture", () => {
  it("redacts credential-shaped strings and configured secrets", () => {
    assert.equal(redactText("Authorization: Bearer abc123def456", []), "[redacted]");
    assert.equal(redactText("hello", ["hello"]), "[redacted]");
    assert.equal(redactText("plain text", []), "plain text");
    const value = redactValue(
      { token: "abc", nested: { password: "secret" } },
      [],
    );
    assert.deepEqual(value, { token: "[redacted]", nested: { password: "[redacted]" } });
  });

  it("redacts oversized captures", () => {
    const value = redactValue("x".repeat(20_000), []);
    assert.equal(value, "[capture omitted: exceeds size limit]");
  });
});

describe("host activity fanout", () => {
  it("keeps all capture flags off and omits sensitive fields by default", () => {
    const diagnostic: OperationalActivity[] = [];
    const activity = createHostActivity({
      level: "off",
      diagnostic: (event) => {
        diagnostic.push(event);
      },
    });
    assert.deepEqual(activity.capture, {
      arguments: false,
      output: false,
      errors: false,
    });
    activity.publish({
      type: "call.started",
      callId: "c1",
      toolName: "bash",
      operation: "device",
      arguments: { command: "echo secret-token" },
    });
    const event = diagnostic[0]!;
    assert.equal("arguments" in event, false);
    assert.equal(typeof event.at, "number");
  });

  it("applies capture flags and redaction to arguments, output, and detail", () => {
    const recorded: HostActivityEvent[] = [];
    const diagnostic: OperationalActivity[] = [];
    const activity = createHostActivity({
      capture: { arguments: true, output: true, errors: true },
      secrets: ["device-token"],
      level: "off",
      history: (event) => { recorded.push(event); },
      diagnostic: (event) => {
        diagnostic.push(event);
      },
    });
    activity.publish({
      type: "call.started",
      callId: "c1",
      toolName: "bash",
      operation: "device",
      arguments: { command: "echo device-token" },
    });
    activity.publish({
      type: "call.ended",
      callId: "c1",
      toolName: "bash",
      operation: "device",
      durationMs: 5,
      outcome: "tool_error",
      output: { stdout: "device-token" },
      detail: { message: "boom" },
    });
    const [started, ended] = recorded;
    assert.ok(started?.type === "call.started" && ended?.type === "call.ended");
    assert.deepEqual(started.arguments, { command: "[redacted]" });
    assert.deepEqual(ended.output, { stdout: "[redacted]" });
    assert.deepEqual(ended.detail, { message: "boom" });
    assert.ok(diagnostic.every((event) => !("toolName" in event) && !("output" in event)));
  });

  it("projects operational events onto the strict allowlist", () => {
    const operational: OperationalActivity[] = [];
    const activity = createHostActivity({
      level: "off",
      operational: (event) => {
        operational.push(event);
      },
    });
    activity.publish({
      type: "call.started",
      callId: "c1",
      toolName: "private-tool",
      operation: "device",
    });
    activity.publish({
      type: "mcp.started",
      serverName: "private-server",
      toolCount: 3,
    });
    assert.equal(operational[0]?.activeCalls, 1);
    assert.equal(operational[1]?.toolCount, 3);
    const keys = Object.keys(operational[0]!).sort();
    assert.ok(!keys.includes("callId"));
    assert.ok(!keys.includes("toolName"));
    assert.ok(!keys.includes("serverName"));
  });

  it("tracks concurrent calls and isolates consumer failures", () => {
    const operational: OperationalActivity[] = [];
    const diagnostic: OperationalActivity[] = [];
    const activity = createHostActivity({
      level: "off",
      operational: (event) => {
        operational.push(event);
      },
      diagnostic: (event) => {
        diagnostic.push(event);
        throw new Error("diagnostic boom");
      },
    });
    activity.publish({
      type: "call.started",
      callId: "a",
      toolName: "t",
      operation: "device",
    });
    activity.publish({
      type: "call.started",
      callId: "b",
      toolName: "t",
      operation: "device",
    });
    activity.publish({
      type: "call.ended",
      callId: "a",
      toolName: "t",
      operation: "device",
      durationMs: 1,
      outcome: "succeeded",
    });
    assert.deepEqual(operational.map((event) => event.activeCalls), [1, 2, 1]);
    assert.equal(operational[2]?.outcome, "succeeded");
    assert.equal(diagnostic.length, 3);
  });
});

describe("file history", () => {
  it("appends redacted events to a private file and survives write errors", async () => {
    if (process.getuid === undefined) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-history-"));
    const filePath = path.join(dir, "history.jsonl");
    try {
      const history = createFileHistory(filePath);
      const activity = createHostActivity({ history, level: "off" });
      activity.publish({
        type: "call.started",
        callId: "c1",
        toolName: "bash",
        operation: "discovery",
        arguments: { command: "echo password" },
      });
      await history({ type: "host.started", at: Date.now() });
      const lines = fs.readFileSync(filePath, "utf8").trim().split("\n");
      assert.equal(lines.length, 2);
      const first = z.object({ arguments: z.unknown().optional(), callId: z.string() })
        .parse(JSON.parse(lines[0]!));
      assert.equal(first.callId, "c1");
      assert.equal(first.arguments, undefined);
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not follow symlinks for the history file on posix", async () => {
    if (process.platform === "win32") return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-history-"));
    const target = path.join(dir, "target");
    const link = path.join(dir, "link");
    fs.writeFileSync(target, "");
    fs.symlinkSync(target, link);
    try {
      const history = createFileHistory(link);
      await history({ type: "host.started", at: Date.now() });
      assert.equal(fs.readFileSync(target, "utf8"), "");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
