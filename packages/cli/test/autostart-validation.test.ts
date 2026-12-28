import { afterEach, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLoginSettings } from "../dist/autostart.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function settingsFile(value: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "device-mcp-login-settings-"));
  directories.push(directory);
  const path = join(directory, "settings.json");
  await writeFile(path, value);
  return path;
}

it("rejects login settings with non-object root or environment", async () => {
  await assert.rejects(readLoginSettings(await settingsFile("[]")), /login settings must be an object/);
  await assert.rejects(
    readLoginSettings(await settingsFile(JSON.stringify({ cwd: "C:\\Device", env: [] }))),
    /login settings env must be an object/,
  );
});

it("rejects unsupported and non-string login environment values", async () => {
  await assert.rejects(
    readLoginSettings(await settingsFile(JSON.stringify({ cwd: "C:\\Device", env: { SECRET: "value" } }))),
    /unsupported login environment variable SECRET/,
  );
  await assert.rejects(
    readLoginSettings(await settingsFile(JSON.stringify({ cwd: "C:\\Device", env: { PATH: 4 } }))),
    /login environment PATH must be a string/,
  );
});

it("accepts valid Windows login settings and ignores unrelated root fields", async () => {
  const path = await settingsFile(`\uFEFF${JSON.stringify({ cwd: "C:\\Device", env: { PATH: "C:\\Tools", DEVICE_MCP_CWD: "C:\\Device" }, ignored: true })}`);
  assert.deepEqual(await readLoginSettings(path), {
    cwd: "C:\\Device",
    env: { PATH: "C:\\Tools", DEVICE_MCP_CWD: "C:\\Device" },
  });
});
