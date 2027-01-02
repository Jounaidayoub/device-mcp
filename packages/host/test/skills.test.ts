import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { INTERNAL_READ_SKILL_TOOL } from "@device-mcp/core";
import { createDeviceHost, startSkillCatalog } from "../dist/index.js";
import type { DeviceHost, McpExecutor, SkillCatalog } from "../dist/index.js";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  condition: () => boolean,
  label: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(25);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function sha256(data: string | Uint8Array): string {
  return `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`;
}

function makeTempDir(prefix = "device-mcp-skills-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

describe("skill catalog", () => {
  it("loads valid skills with sha256 digests and nested references and scripts", async () => {
    const dir = makeTempDir();
    const skillMd = "---\nname: alpha\ndescription: Alpha skill\n---\n\n# Alpha\n";
    const guideMd = "# Guide\n\nDetailed steps.\n";
    const scriptSh = "#!/usr/bin/env sh\necho ok\n";
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    writeFile(path.join(dir, "alpha", "SKILL.md"), skillMd);
    writeFile(path.join(dir, "alpha", "references", "guide.md"), guideMd);
    writeFile(path.join(dir, "alpha", "scripts", "run.sh"), scriptSh);
    writeFile(path.join(dir, "alpha", "assets", "icon.png"), pngBytes);

    let catalog: SkillCatalog | null = null;
    try {
      catalog = await startSkillCatalog({ dir, pollIntervalMs: 60_000 });
      const skills = catalog.skills();
      assert.equal(skills.length, 1);
      const alpha = skills[0]!;
      assert.equal(alpha.name, "alpha");
      assert.equal(alpha.description, "Alpha skill");
      assert.deepEqual(alpha.frontmatter, {
        name: "alpha",
        description: "Alpha skill",
      });
      assert.equal(alpha.baseDir, path.resolve(dir, "alpha"));
      assert.deepEqual(alpha.files, [
        {
          path: "SKILL.md",
          size: Buffer.byteLength(skillMd),
          digest: sha256(skillMd),
        },
        {
          path: "assets/icon.png",
          size: pngBytes.byteLength,
          digest: sha256(pngBytes),
        },
        {
          path: "references/guide.md",
          size: Buffer.byteLength(guideMd),
          digest: sha256(guideMd),
        },
        {
          path: "scripts/run.sh",
          size: Buffer.byteLength(scriptSh),
          digest: sha256(scriptSh),
        },
      ]);

      const readGuide = await catalog.readFile("alpha", "references/guide.md");
      assert.deepEqual(readGuide, {
        content: guideMd,
        encoding: "utf8",
        mimeType: "text/markdown",
        size: Buffer.byteLength(guideMd),
        digest: sha256(guideMd),
      });

      const readScript = await catalog.readFile("alpha", "scripts/run.sh");
      assert.equal(readScript.encoding, "utf8");
      assert.equal(readScript.mimeType, "text/x-shellscript");
      assert.equal(readScript.content, scriptSh);

      const readIcon = await catalog.readFile("alpha", "assets/icon.png");
      assert.deepEqual(readIcon, {
        content: Buffer.from(pngBytes).toString("base64"),
        encoding: "base64",
        mimeType: "image/png",
        size: pngBytes.byteLength,
        digest: sha256(pngBytes),
      });
    } finally {
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles missing directory as empty and detects when it is later created", async () => {
    const parent = makeTempDir();
    const dir = path.join(parent, "skills");
    let catalog: SkillCatalog | null = null;
    let host: DeviceHost | null = null;
    let changes = 0;
    try {
      catalog = await startSkillCatalog({
        dir,
        pollIntervalMs: 30,
        debounceMs: 20,
      });
      assert.deepEqual(catalog.skills(), []);
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "skills-host",
        cwd: parent,
        skillCatalog: catalog,
      });
      assert.deepEqual(host.info.skills, []);
      host.subscribe(() => {
        changes += 1;
      });

      writeFile(
        path.join(dir, "hello", "SKILL.md"),
        "---\nname: hello\ndescription: Hello skill\n---\n\nHi\n",
      );
      await waitFor(() => changes > 0, "skills directory created");
      assert.equal(host.info.skills?.length, 1);
      assert.equal(
        (host.info.skills as ReadonlyArray<{ name: string }> | undefined)?.[0]?.name,
        "hello",
      );
    } finally {
      await host?.close?.();
      await catalog?.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it("skips invalid frontmatter with a warning and keeps valid skills", async () => {
    const dir = makeTempDir();
    const warnings: Array<{ path: string; message: string }> = [];
    writeFile(path.join(dir, "broken", "SKILL.md"), "no frontmatter here\n");
    writeFile(
      path.join(dir, "valid", "SKILL.md"),
      "---\nname: valid\ndescription: Works\n---\n\nBody\n",
    );
    let catalog: SkillCatalog | null = null;
    try {
      catalog = await startSkillCatalog({
        dir,
        pollIntervalMs: 60_000,
        onWarning: (warning) => warnings.push(warning),
      });
      assert.deepEqual(
        catalog.skills().map((skill) => skill.name),
        ["valid"],
      );
      assert.ok(warnings.some((warning) => warning.path.includes("broken")));
    } finally {
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects symlinks and path traversal in loading and readFile", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir("device-mcp-outside-");
    const secretFile = path.join(outside, "secret.txt");
    writeFile(secretFile, "top-secret");

    writeFile(
      path.join(dir, "safe", "SKILL.md"),
      "---\nname: safe\ndescription: Safe skill\n---\n\nSafe\n",
    );
    writeFile(path.join(dir, "safe", "references", "note.md"), "initial note");
    writeFile(
      path.join(dir, "linked", "SKILL.md"),
      "---\nname: linked\ndescription: Linked skill\n---\n\nLinked\n",
    );
    fs.symlinkSync(secretFile, path.join(dir, "linked", "secret.txt"));

    const warnings: Array<{ path: string; message: string }> = [];
    let catalog: SkillCatalog | null = null;
    try {
      catalog = await startSkillCatalog({
        dir,
        pollIntervalMs: 60_000,
        onWarning: (warning) => warnings.push(warning),
      });
      assert.deepEqual(
        catalog.skills().map((skill) => skill.name),
        ["safe"],
      );
      assert.ok(warnings.some((warning) => warning.path.includes("linked")));

      await assert.rejects(() => catalog!.readFile("safe", "../safe/SKILL.md"));
      await assert.rejects(() => catalog!.readFile("safe", "/etc/passwd"));
      await assert.rejects(() => catalog!.readFile("safe", "references\\note.md"));
      await assert.rejects(() => catalog!.readFile("safe", "missing.md"));
      await assert.rejects(() => catalog!.readFile("linked", "secret.txt"));

      const notePath = path.join(dir, "safe", "references", "note.md");
      fs.unlinkSync(notePath);
      fs.symlinkSync(secretFile, notePath);
      await assert.rejects(() => catalog!.readFile("safe", "references/note.md"));

      const refsDir = path.join(dir, "safe", "references");
      fs.rmSync(refsDir, { recursive: true, force: true });
      fs.symlinkSync(outside, refsDir);
      await assert.rejects(() => catalog!.readFile("safe", "references/note.md"));
    } finally {
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("emits hostChanged via subscribe when a skill file changes", async () => {
    const dir = makeTempDir();
    const skillPath = path.join(dir, "ops", "SKILL.md");
    writeFile(
      skillPath,
      "---\nname: ops\ndescription: Ops v1\n---\n\nVersion 1\n",
    );
    let catalog: SkillCatalog | null = null;
    let host: DeviceHost | null = null;
    const notifications: string[] = [];
    try {
      catalog = await startSkillCatalog({
        dir,
        pollIntervalMs: 30,
        debounceMs: 20,
      });
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "ops-host",
        cwd: dir,
        skillCatalog: catalog,
      });
      host.subscribe((info) => {
        notifications.push(info.skills?.[0]?.description ?? "");
      });

      const updated = "---\nname: ops\ndescription: Ops v2\n---\n\nVersion 2\n";
      await sleep(20);
      writeFile(skillPath, updated);

      await waitFor(() => notifications.includes("Ops v2"), "skill change notification");
      assert.equal(host.info.skills?.[0]?.description, "Ops v2");
      assert.equal(
        host.info.skills?.[0]?.files.find((file) => file.path === "SKILL.md")?.digest,
        sha256(updated),
      );
    } finally {
      await host?.close?.();
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves INTERNAL_READ_SKILL_TOOL for utf8, binary base64, and errors", async () => {
    const dir = makeTempDir();
    const skillMd = "---\nname: media\ndescription: Media skill\n---\n\nBody\n";
    const binBytes = new Uint8Array([0x00, 0xff, 0x10, 0x20]);
    writeFile(path.join(dir, "media", "SKILL.md"), skillMd);
    writeFile(path.join(dir, "media", "assets", "blob.bin"), binBytes);
    let catalog: SkillCatalog | null = null;
    let host: DeviceHost | null = null;
    try {
      catalog = await startSkillCatalog({ dir, pollIntervalMs: 60_000 });
      host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "media-host",
        cwd: dir,
        skillCatalog: catalog,
      });

      assert.equal(
        host.info.tools.some((tool) => tool.name === INTERNAL_READ_SKILL_TOOL),
        false,
      );

      const utf8Result = await host.execute({
        id: crypto.randomUUID(),
        name: INTERNAL_READ_SKILL_TOOL,
        arguments: { skill: "media", path: "SKILL.md" },
      });
      assert.equal(utf8Result.isError ?? false, false);
      assert.equal(
        utf8Result.content[0]?.type === "text" ? utf8Result.content[0].text : "",
        skillMd,
      );
      assert.deepEqual(utf8Result.structuredContent, {
        skill: "media",
        path: "SKILL.md",
        content: skillMd,
        encoding: "utf8",
        mimeType: "text/markdown",
        size: Buffer.byteLength(skillMd),
        digest: sha256(skillMd),
      });

      const binResult = await host.execute({
        id: crypto.randomUUID(),
        name: INTERNAL_READ_SKILL_TOOL,
        arguments: { skill: "media", path: "assets/blob.bin" },
      });
      assert.equal(binResult.isError ?? false, false);
      assert.deepEqual(binResult.structuredContent, {
        skill: "media",
        path: "assets/blob.bin",
        content: Buffer.from(binBytes).toString("base64"),
        encoding: "base64",
        mimeType: "application/octet-stream",
        size: binBytes.byteLength,
        digest: sha256(binBytes),
      });

      const traversalResult = await host.execute({
        id: crypto.randomUUID(),
        name: INTERNAL_READ_SKILL_TOOL,
        arguments: { skill: "media", path: "../media/SKILL.md" },
      });
      assert.equal(traversalResult.isError, true);

      const missingResult = await host.execute({
        id: crypto.randomUUID(),
        name: INTERNAL_READ_SKILL_TOOL,
        arguments: { skill: "media", path: "nope.md" },
      });
      assert.equal(missingResult.isError, true);

      const badArgs = await host.execute({
        id: crypto.randomUUID(),
        name: INTERNAL_READ_SKILL_TOOL,
        arguments: { skill: "media" },
      });
      assert.equal(badArgs.isError, true);
    } finally {
      await host?.close?.();
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles duplicate frontmatter names deterministically and warns", async () => {
    const dir = makeTempDir();
    writeFile(
      path.join(dir, "group-b", "dup", "SKILL.md"),
      "---\nname: dup\ndescription: From group B\n---\n\nB\n",
    );
    writeFile(
      path.join(dir, "group-a", "dup", "SKILL.md"),
      "---\nname: dup\ndescription: From group A\n---\n\nA\n",
    );
    const warnings: Array<{ path: string; message: string }> = [];
    let catalog: SkillCatalog | null = null;
    try {
      catalog = await startSkillCatalog({
        dir,
        pollIntervalMs: 60_000,
        onWarning: (warning) => warnings.push(warning),
      });
      const skills = catalog.skills();
      assert.equal(skills.length, 1);
      assert.equal(skills[0]?.description, "From group A");
      assert.equal(skills[0]?.baseDir, path.resolve(dir, "group-a", "dup"));
      assert.ok(warnings.some((warning) => warning.message.includes("duplicate skill name")));
    } finally {
      await catalog?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("omits skills on DeviceInfo when skillCatalog is not provided and reserves internal tool name", async () => {
    const executor: McpExecutor = {
      name: "ext",
      tools: [
        {
          name: INTERNAL_READ_SKILL_TOOL,
          description: "Colliding",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "ext_ok",
          description: "Ok",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      async execute() {
        return { content: [{ type: "text", text: "ok" }] };
      },
      async close() {},
    };
    const host = createDeviceHost({
      id: crypto.randomUUID(),
      name: "no-skills-host",
      cwd: process.cwd(),
      mcp: [executor],
    });
    try {
      assert.equal(host.info.skills, undefined);
      assert.equal(
        host.info.tools.some((tool) => tool.name === INTERNAL_READ_SKILL_TOOL),
        false,
      );
      assert.ok(host.info.tools.some((tool) => tool.name === "ext_ok"));
    } finally {
      await host.close?.();
    }
  });
});
