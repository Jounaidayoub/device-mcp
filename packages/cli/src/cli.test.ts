import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "./args.js";
import { configDir } from "./credentials.js";

test("parseArgs defaults to run ws", () => {
  const options = parseArgs(["node", "device-mcp"]);
  assert.equal(options.command, "run");
  assert.equal(options.mode, "ws");
  assert.equal(options.port, 7332);
});

test("parseArgs pair with token and http mode", () => {
  const options = parseArgs(["node", "device-mcp", "pair", "--token", "setup_x", "--mode", "http", "--port", "8000"]);
  assert.equal(options.command, "pair");
  assert.equal(options.token, "setup_x");
  assert.equal(options.mode, "http");
  assert.equal(options.port, 8000);
});

test("configDir is under home", () => {
  assert.ok(configDir().includes("device-mcp"));
});
