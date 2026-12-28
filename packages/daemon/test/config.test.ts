import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_GATEWAY_STALE_THRESHOLD_MS,
  DEFAULT_PING_INTERVAL_MS,
  DEFAULT_PONG_TIMEOUT_MS,
  credentialPath,
  deviceRuntimeConfigFromEnv,
  mcpConfigPath,
  parsePositiveIntEnv,
} from "../dist/config.js";
import { DEFAULT_MAX_INLINE_OUTPUT_BYTES } from "@device-mcp/host";

describe("CLI runtime config env", () => {
  it("uses defaults when env is unset", () => {
    const config = deviceRuntimeConfigFromEnv({});
    assert.equal(config.maxInlineOutputBytes, DEFAULT_MAX_INLINE_OUTPUT_BYTES);
    assert.equal(config.spillDir, undefined);
    assert.equal(config.cwd, process.cwd());
    assert.equal(config.pingIntervalMs, DEFAULT_PING_INTERVAL_MS);
    assert.equal(config.pongTimeoutMs, DEFAULT_PONG_TIMEOUT_MS);
    assert.equal(DEFAULT_PING_INTERVAL_MS, 30_000);
    assert.equal(DEFAULT_PONG_TIMEOUT_MS, 10_000);
    assert.equal(DEFAULT_GATEWAY_STALE_THRESHOLD_MS, 75_000);
  });

  it("reads and trims every env override", () => {
    const config = deviceRuntimeConfigFromEnv({
      DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES: "1024",
      DEVICE_MCP_SPILL_DIR: " /tmp/custom-spill ",
      DEVICE_MCP_CWD: " /tmp/custom-cwd ",
      DEVICE_MCP_PING_INTERVAL_MS: "5000",
      DEVICE_MCP_PONG_TIMEOUT_MS: "2000",
    });
    assert.deepEqual(config, {
      maxInlineOutputBytes: 1024,
      spillDir: "/tmp/custom-spill",
      cwd: "/tmp/custom-cwd",
      pingIntervalMs: 5000,
      pongTimeoutMs: 2000,
    });
    assert.equal(
      deviceRuntimeConfigFromEnv({ DEVICE_MCP_SPILL_DIR: "   " }).spillDir,
      undefined,
    );
  });

  it("rejects invalid positive integer values", () => {
    for (const invalid of ["0", "-5", "1.5", "abc", "10ms"]) {
      assert.throws(() =>
        deviceRuntimeConfigFromEnv({
          DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES: invalid,
        }),
      );
      assert.throws(() =>
        deviceRuntimeConfigFromEnv({ DEVICE_MCP_PING_INTERVAL_MS: invalid }),
      );
      assert.throws(() =>
        deviceRuntimeConfigFromEnv({ DEVICE_MCP_PONG_TIMEOUT_MS: invalid }),
      );
      assert.throws(() =>
        deviceRuntimeConfigFromEnv({
          GATEWAY_SOCKET_STALE_THRESHOLD_MS: invalid,
        }),
      );
      assert.throws(() => parsePositiveIntEnv("TEST", invalid, 1));
    }
    assert.equal(parsePositiveIntEnv("TEST", "9", 1), 9);
    assert.equal(parsePositiveIntEnv("TEST", undefined, 1), 1);
  });

  it("validates ping plus pong against the gateway stale threshold", () => {
    assert.doesNotThrow(() =>
      deviceRuntimeConfigFromEnv({
        DEVICE_MCP_PING_INTERVAL_MS: "50000",
        DEVICE_MCP_PONG_TIMEOUT_MS: "24999",
      }),
    );
    assert.throws(
      () =>
        deviceRuntimeConfigFromEnv({
          DEVICE_MCP_PING_INTERVAL_MS: "50000",
          DEVICE_MCP_PONG_TIMEOUT_MS: "25000",
        }),
      /stale threshold/,
    );
    assert.throws(
      () =>
        deviceRuntimeConfigFromEnv({
          DEVICE_MCP_PING_INTERVAL_MS: "65000",
          DEVICE_MCP_PONG_TIMEOUT_MS: "10000",
        }),
      /75000ms/,
    );
    assert.doesNotThrow(() =>
      deviceRuntimeConfigFromEnv({
        DEVICE_MCP_PING_INTERVAL_MS: "60000",
        DEVICE_MCP_PONG_TIMEOUT_MS: "10000",
        GATEWAY_SOCKET_STALE_THRESHOLD_MS: "120000",
      }),
    );
    assert.throws(
      () =>
        deviceRuntimeConfigFromEnv({
          DEVICE_MCP_PING_INTERVAL_MS: "20000",
          DEVICE_MCP_PONG_TIMEOUT_MS: "10000",
          GATEWAY_SOCKET_STALE_THRESHOLD_MS: "30000",
        }),
      /30000ms/,
    );
  });

  it("honors DEVICE_MCP_CONFIG_DIR for credential and mcp.json paths", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-config-"));
    const previous = process.env.DEVICE_MCP_CONFIG_DIR;
    try {
      process.env.DEVICE_MCP_CONFIG_DIR = tempDir;
      assert.equal(credentialPath(), path.join(tempDir, "credential.json"));
      assert.equal(mcpConfigPath(), path.join(tempDir, "mcp.json"));
      process.env.DEVICE_MCP_CONFIG_DIR = "   ";
      assert.notEqual(path.dirname(credentialPath()), tempDir);
    } finally {
      if (previous === undefined) delete process.env.DEVICE_MCP_CONFIG_DIR;
      else process.env.DEVICE_MCP_CONFIG_DIR = previous;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
