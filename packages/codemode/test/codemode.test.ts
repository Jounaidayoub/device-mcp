import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import {
  createCodeModeTool,
  renderCodeModeDescription,
  SEARCH_SIGNATURE,
  summarizeCatalog,
  type CallableTool,
  type ToolEntry,
  type ToolNamespace,
} from "../dist/index.js";

function makeCallable(
  name: string,
  description: string,
  execute: (args: JsonObject, signal: AbortSignal) => Promise<ToolCallResult>,
  options?: {
    properties?: Record<string, JsonObject>;
    required?: string[];
    pinned?: boolean;
  },
): CallableTool {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: options?.properties ?? {},
      ...(options?.required && options.required.length > 0
        ? { required: options.required }
        : {}),
    },
    ...(options?.pinned ? { pinned: true } : {}),
    execute,
  };
}

describe("@device-mcp/codemode", () => {
  it("executes namespaced tools, supports bracket notation, Object.keys, and cross-namespace chaining", async () => {
    const writes: Array<{ path: string; content: string }> = [];
    const entries: ToolEntry[] = [
      {
        name: "alpha",
        description: "Primary build box",
        tools: [
          makeCallable(
            "run_cmd",
            "Run a shell command",
            async (args) => ({
              content: [{ type: "text", text: `out:${String(args.command)}` }],
            }),
            { properties: { command: { type: "string" } }, required: ["command"] },
          ),
          makeCallable(
            "my-tool",
            "Hyphenated custom tool",
            async () => ({
              content: [{ type: "text", text: "hyphen-ok" }],
            }),
          ),
        ],
      },
      {
        name: "beta-node",
        description: "Secondary storage node",
        tools: [
          makeCallable(
            "write_file",
            "Write a file",
            async (args) => {
              writes.push({
                path: String(args.path),
                content: String(args.content),
              });
              return { content: [{ type: "text", text: "written" }] };
            },
            {
              properties: {
                path: { type: "string" },
                content: { type: "string" },
              },
              required: ["path", "content"],
            },
          ),
        ],
      },
    ];

    const tool = createCodeModeTool(entries);
    assert.equal(tool.definition.name, "codemode");

    const result = await tool.execute(`
      const namespaces = Object.keys(tools);
      const raw = await tools.alpha.run_cmd({ command: "uname" });
      const hyphen = await tools.alpha["my-tool"]();
      const payload = raw.toUpperCase() + "|" + hyphen;
      const ack = await tools["beta-node"].write_file({
        path: "/tmp/out.txt",
        content: payload,
      });
      return { namespaces, payload, ack };
    `);

    assert.equal(result.isError, undefined);
    assert.deepEqual(writes, [
      { path: "/tmp/out.txt", content: "OUT:UNAME|hyphen-ok" },
    ]);
    assert.deepEqual(
      JSON.parse((result.content[0] as { type: "text"; text: string }).text),
      {
        namespaces: ["alpha", "beta-node"],
        payload: "OUT:UNAME|hyphen-ok",
        ack: "written",
      },
    );
  });

  it("preserves tool names that collide with object prototype properties", async () => {
    const tool = createCodeModeTool([
      {
        name: "__proto__",
        tools: [
          makeCallable("constructor", "Prototype-colliding tool", async () => ({
            content: [{ type: "text", text: "safe" }],
          })),
        ],
      },
    ]);

    const result = await tool.execute(
      `return await tools["__proto__"]["constructor"]();`,
    );

    assert.equal(result.isError, undefined);
    assert.equal(
      (result.content[0] as { type: "text"; text: string }).text,
      "safe",
    );
  });

  it("supports BM25 progressive search, namespace filtering, pagination, and tools.search alias", async () => {
    const entries: ToolEntry[] = [
      {
        name: "browser",
        description: "Browser automation",
        tools: [
          makeCallable("list_tabs", "List open browser tabs", async () => ({
            content: [{ type: "text", text: "ok" }],
          })),
          makeCallable(
            "take_screenshot",
            "Capture a PNG screenshot of the active tab",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
          ),
        ],
      },
      {
        name: "files",
        description: "Filesystem operations",
        tools: [
          makeCallable(
            "read",
            "Read file contents from disk",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            { properties: { path: { type: "string" } }, required: ["path"] },
          ),
          makeCallable(
            "write",
            "Write file contents to disk",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            { properties: { path: { type: "string" } }, required: ["path"] },
          ),
        ],
      },
    ];

    const tool = createCodeModeTool(entries);
    const result = await tool.execute(`
      const shot = search("screenshot");
      const filesOnly = search({ namespace: "files" });
      const paged = await tools.search({ limit: 2, offset: 1 });
      return { shot, filesOnly, paged };
    `);

    assert.equal(result.isError, undefined);
    const parsed = JSON.parse(
      (result.content[0] as { type: "text"; text: string }).text,
    ) as {
      shot: { items: Array<{ path: string; signature: string }> };
      filesOnly: { items: Array<{ path: string }> };
      paged: {
        items: Array<{ path: string }>;
        remaining: number;
        next: { offset: number } | null;
      };
    };

    assert.equal(parsed.shot.items[0]?.path, "tools.browser.take_screenshot");
    assert.deepEqual(
      parsed.filesOnly.items.map((item) => item.path),
      ["tools.files.read", "tools.files.write"],
    );
    assert.equal(parsed.paged.items.length, 2);
    assert.equal(parsed.paged.remaining, 1);
    assert.deepEqual(parsed.paged.next, { offset: 3 });
  });

  it("produces self-correcting UnknownTool and namespace-not-callable hints", async () => {
    const entries: ToolEntry[] = [
      {
        name: "github",
        tools: [
          makeCallable("list_issues", "List repository issues", async () => ({
            content: [{ type: "text", text: "ok" }],
          })),
          makeCallable("create_issue", "Create a repository issue", async () => ({
            content: [{ type: "text", text: "ok" }],
          })),
        ],
      },
    ];

    const tool = createCodeModeTool(entries);

    const typoResult = await tool.execute(`await tools.github.list_issue();`);
    assert.equal(typoResult.isError, true);
    const typoText = (typoResult.content[0] as { type: "text"; text: string })
      .text;
    assert.match(typoText, /UnknownTool/);
    assert.match(typoText, /Did you mean tools\.github\.list_issues\?/);

    const nsResult = await tool.execute(`await tools.github();`);
    assert.equal(nsResult.isError, true);
    const nsText = (nsResult.content[0] as { type: "text"; text: string }).text;
    assert.match(nsText, /UnknownTool/);
    assert.match(nsText, /is not callable, it is a namespace/);
    assert.match(nsText, /tools\.github\.(list_issues|create_issue)/);
  });

  it("omits search() when catalog is complete and includes search() + tools[path] warning when partial", () => {
    const alphaTools: CallableTool[] = [];
    const betaTools: CallableTool[] = [];
    for (let i = 0; i < 6; i++) {
      alphaTools.push(
        makeCallable(
          `op_${i}`,
          `Perform alpha operation number ${i} with detailed arguments`,
          async () => ({ content: [] }),
          {
            properties: { target: { type: "string" }, count: { type: "number" } },
            required: ["target"],
          },
        ),
      );
      betaTools.push(
        makeCallable(
          `task_${i}`,
          `Perform beta task number ${i} with detailed arguments`,
          async () => ({ content: [] }),
          {
            properties: { source: { type: "string" }, dryRun: { type: "boolean" } },
            required: ["source"],
          },
        ),
      );
    }
    const entries: ToolEntry[] = [
      makeCallable(
        "pinned_status",
        "Always shown status tool",
        async () => ({ content: [] }),
        { pinned: true },
      ),
      { name: "alpha", description: "Alpha tools", tools: alphaTools },
      { name: "beta", description: "Beta tools", tools: betaTools },
    ];

    const completeSummary = summarizeCatalog(entries, { budget: 2_000 });
    assert.equal(completeSummary.complete, true);
    const completeDesc = renderCodeModeDescription(entries, { budget: 2_000 });
    assert.equal(
      completeDesc.includes("The catalog is complete. Do not guess tool names."),
      true,
    );
    assert.equal(completeDesc.includes(SEARCH_SIGNATURE), false);
    assert.equal(completeDesc.includes("no code fence"), true);
    assert.equal(completeDesc.includes("Promise.allSettled"), true);

    const partialSummary = summarizeCatalog(entries, { budget: 100 });
    assert.equal(partialSummary.complete, false);
    const partialDesc = renderCodeModeDescription(entries, { budget: 100 });
    assert.equal(partialDesc.includes("The catalog is partial."), true);
    assert.equal(partialDesc.includes("tools[path]"), true);
    assert.equal(partialDesc.includes(SEARCH_SIGNATURE), true);
    assert.equal(partialDesc.includes("tools.pinned_status"), true);
    assert.equal(
      partialDesc.includes("## Available tools (call only inside `codemode`)"),
      true,
    );

    const emptyDesc = renderCodeModeDescription([]);
    assert.equal(
      emptyDesc.includes("No Code Mode tools are currently available."),
      true,
    );
  });

  it("keeps pinned tools and stops round-robin cleanly when pinned listings exhaust the budget", () => {
    const entries: ToolEntry[] = [
      {
        name: "ns_a",
        description: "Namespace A",
        tools: [
          makeCallable(
            "pinned_a",
            "Pinned tool with a long description to consume the entire token budget cleanly",
            async () => ({ content: [] }),
            { pinned: true },
          ),
          makeCallable("extra_a", "Tiny", async () => ({ content: [] })),
        ],
      },
      {
        name: "ns_b",
        description: "Namespace B",
        tools: [
          makeCallable(
            "pinned_b",
            "Another pinned tool with a long description to exceed budget",
            async () => ({ content: [] }),
            { pinned: true },
          ),
          makeCallable("extra_b", "Tiny", async () => ({ content: [] })),
        ],
      },
    ];

    const summary = summarizeCatalog(entries, { budget: 10 });
    assert.equal(summary.complete, false);
    assert.deepEqual(
      summary.namespaces.map((ns) => ns.entries.map((entry) => entry.path)),
      [["ns_a.pinned_a"], ["ns_b.pinned_b"]],
    );
  });

  it("enforces maxToolCalls, propagates tool errors, forwards AbortSignal, and passes images through", async () => {
    let observedAbort = false;
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const ns: ToolNamespace = {
      name: "ops",
      tools: [
        makeCallable("ping", "Ping", async () => ({
          content: [{ type: "text", text: "pong" }],
        })),
        makeCallable("fail", "Always fail", async () => ({
          content: [{ type: "text", text: "disk full" }],
          isError: true,
        })),
        makeCallable("hang", "Wait for abort", async (_args, signal) => {
          return new Promise<ToolCallResult>((_, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                observedAbort = true;
                reject(new Error("aborted by caller"));
              },
              { once: true },
            );
          });
        }),
        makeCallable("screenshot", "Capture image", async () => ({
          content: [
            { type: "text", text: "captured 1x1" },
            { type: "image", data: pngBase64, mimeType: "image/png" },
          ],
        })),
      ],
    };

    const tool = createCodeModeTool([ns], { maxToolCalls: 2 });

    const limitResult = await tool.execute(`
      await tools.ops.ping();
      await tools.ops.ping();
      await tools.ops.ping();
    `);
    assert.equal(limitResult.isError, true);
    assert.match(
      (limitResult.content[0] as { type: "text"; text: string }).text,
      /ToolCallLimitExceeded/,
    );

    const errResult = await tool.execute(`await tools.ops.fail();`);
    assert.equal(errResult.isError, true);
    assert.match(
      (errResult.content[0] as { type: "text"; text: string }).text,
      /disk full/,
    );

    const controller = new AbortController();
    const pending = tool.execute(`return await tools.ops.hang();`, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const abortResult = await pending;
    assert.equal(abortResult.isError, true);
    assert.equal(observedAbort, true);

    const imgResult = await tool.execute(`
      const shot = await tools.ops.screenshot();
      return { shot };
    `);
    assert.equal(imgResult.isError, undefined);
    assert.equal(imgResult.content.length, 2);
    const textBlock = imgResult.content[0] as { type: "text"; text: string };
    const imageBlock = imgResult.content[1] as {
      type: "image";
      data: string;
      mimeType: string;
    };
    assert.equal(textBlock.text.includes(pngBase64), false);
    assert.equal(textBlock.text.includes("captured 1x1"), true);
    assert.deepEqual(imageBlock, {
      type: "image",
      data: pngBase64,
      mimeType: "image/png",
    });
  });

  it("enforces sandbox global isolation, timeoutMs, invalid limits, and maxOutputBytes", async () => {
    const entries: ToolEntry[] = [
      {
        name: "sys",
        tools: [
          makeCallable("slow", "Slow tool", async (_args, signal) => {
            return new Promise<ToolCallResult>((resolve, reject) => {
              const timer = setTimeout(
                () => resolve({ content: [{ type: "text", text: "done" }] }),
                500,
              );
              signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  reject(new Error("aborted"));
                },
                { once: true },
              );
            });
          }),
        ],
      },
    ];

    const isoTool = createCodeModeTool(entries);
    const isoResult = await isoTool.execute(`
      let functionBlocked = false;
      try {
        Function("return 1")();
      } catch {
        functionBlocked = true;
      }
      let newFunctionBlocked = false;
      try {
        new Function("return 1")();
      } catch {
        newFunctionBlocked = true;
      }
      return {
        hasFetch: typeof fetch !== "undefined",
        hasProcess: typeof process !== "undefined",
        hasGlobalThis: typeof globalThis !== "undefined",
        hasEval: typeof eval !== "undefined",
        functionBlocked,
        newFunctionBlocked,
      };
    `);
    assert.equal(isoResult.isError, undefined);
    assert.deepEqual(
      JSON.parse((isoResult.content[0] as { type: "text"; text: string }).text),
      {
        hasFetch: false,
        hasProcess: false,
        hasGlobalThis: false,
        hasEval: false,
        functionBlocked: true,
        newFunctionBlocked: true,
      },
    );

    const timeoutTool = createCodeModeTool(entries, { timeoutMs: 30 });
    const timeoutResult = await timeoutTool.execute(
      `return await tools.sys.slow();`,
    );
    assert.equal(timeoutResult.isError, true);
    assert.match(
      (timeoutResult.content[0] as { type: "text"; text: string }).text,
      /TimeoutExceeded|timed out/i,
    );

    const invalidLimitTool = createCodeModeTool(entries, { timeoutMs: 0 });
    const invalidLimitResult = await invalidLimitTool.execute(`return 1;`);
    assert.equal(invalidLimitResult.isError, true);
    assert.match(
      (invalidLimitResult.content[0] as { type: "text"; text: string }).text,
      /ExecutionFailure/,
    );

    const outputLimitedTool = createCodeModeTool(entries, {
      maxOutputBytes: 64,
    });
    const outputResult = await outputLimitedTool.execute(
      `return "x".repeat(500);`,
    );
    assert.equal(outputResult.isError, undefined);
    const outText = (outputResult.content[0] as { type: "text"; text: string })
      .text;
    assert.equal(outText.length < 300, true);
    assert.equal(outText.includes("truncated"), true);
  });

  it("isolates captured images across concurrent execute() runs", async () => {
    const imgA = "QUFBQQ==";
    const imgB = "QkJCQg==";
    const tool = createCodeModeTool([
      {
        name: "cam",
        tools: [
          makeCallable("snap", "Take delayed snapshot", async (args) => {
            const label = String(args.label ?? "");
            await new Promise((resolve) =>
              setTimeout(resolve, label === "a" ? 25 : 5),
            );
            return {
              content: [
                { type: "text", text: `shot:${label}` },
                {
                  type: "image",
                  data: label === "a" ? imgA : imgB,
                  mimeType: "image/png",
                },
              ],
            };
          }),
        ],
      },
    ]);

    const [resA, resB] = await Promise.all([
      tool.execute(`return await tools.cam.snap({ label: "a" });`),
      tool.execute(`return await tools.cam.snap({ label: "b" });`),
    ]);

    assert.equal(resA.isError, undefined);
    assert.equal(resB.isError, undefined);
    assert.equal(resA.content.length, 2);
    assert.equal(resB.content.length, 2);
    assert.deepEqual(resA.content[1], {
      type: "image",
      data: imgA,
      mimeType: "image/png",
    });
    assert.deepEqual(resB.content[1], {
      type: "image",
      data: imgB,
      mimeType: "image/png",
    });
  });

  it("compacts multi-line JSDoc signatures in inline catalog while keeping search() verbose and sorts pinned tools first", async () => {
    const entries: ToolEntry[] = [
      {
        name: "box",
        description: "Test host",
        tools: [
          makeCallable(
            "browse_execute",
            "Run browser automation script",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            {
              properties: {
                code: {
                  type: "string",
                  description:
                    "Multi-line JSDoc description\nLine two with details\nLine three with more details",
                },
                timeoutMs: {
                  type: "integer",
                  minimum: 0,
                  description: "Optional timeout in milliseconds",
                },
              },
              required: ["code"],
            },
          ),
          makeCallable(
            "write",
            "Write a file",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            {
              pinned: true,
              properties: {
                path: { type: "string", description: "Target path" },
              },
              required: ["path"],
            },
          ),
          makeCallable(
            "read",
            "Read a file",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            {
              pinned: true,
              properties: {
                path: { type: "string", description: "Source path" },
              },
              required: ["path"],
            },
          ),
          makeCallable(
            "edit",
            "Edit a file",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            {
              pinned: true,
              properties: {
                path: { type: "string", description: "File path" },
              },
              required: ["path"],
            },
          ),
          makeCallable(
            "bash",
            "Run shell command",
            async () => ({ content: [{ type: "text", text: "ok" }] }),
            {
              pinned: true,
              properties: {
                command: { type: "string", description: "Shell command" },
              },
              required: ["command"],
            },
          ),
        ],
      },
    ];

    const summary = summarizeCatalog(entries);
    const ns = summary.namespaces[0];
    assert.ok(ns);
    assert.deepEqual(ns.tools, [
      "box.bash",
      "box.edit",
      "box.read",
      "box.write",
      "box.browse_execute",
    ]);
    assert.deepEqual(
      ns.entries.map((entry) => entry.path),
      ["box.bash", "box.edit", "box.read", "box.write", "box.browse_execute"],
    );
    for (const entry of ns.entries) {
      assert.equal(entry.line.includes("\n"), false);
      assert.equal(entry.line.includes("Multi-line JSDoc description"), false);
    }

    const browseLine = ns.entries.find(
      (entry) => entry.path === "box.browse_execute",
    )?.line;
    assert.ok(browseLine);
    assert.equal(
      browseLine.includes(
        "tools.box.browse_execute({ code: string, timeoutMs?: number }): Promise<unknown>",
      ),
      true,
    );

    const tool = createCodeModeTool(entries);
    const searchRes = await tool.execute(`return search("browse_execute");`);
    assert.equal(searchRes.isError, undefined);
    const parsed = JSON.parse(
      (searchRes.content[0] as { type: "text"; text: string }).text,
    ) as { items: Array<{ path: string; signature: string }> };
    const fullSignature = parsed.items[0]?.signature ?? "";
    assert.equal(fullSignature.includes("Multi-line JSDoc description"), true);
    assert.equal(fullSignature.includes("\n"), true);
  });

  it("strips captured image base64 from structuredContent without mutating original or truncating output", async () => {
    const largeBase64 = "A".repeat(100_000);
    const structuredContent = {
      type: "image",
      data: largeBase64,
      mimeType: "image/png",
      note: "100x100",
    };
    const nestedStructuredContent = {
      meta: { label: "nested" },
      raw: largeBase64,
      items: [
        {
          type: "image",
          data: largeBase64,
          mimeType: "image/png",
          note: "nested-note",
        },
      ],
    };

    const tool = createCodeModeTool([
      {
        name: "fs",
        tools: [
          makeCallable("read", "Read a file", async () => ({
            content: [
              { type: "text", text: "Read image file [image/png]" },
              { type: "image", data: largeBase64, mimeType: "image/png" },
            ],
            structuredContent,
          })),
          makeCallable("read_nested", "Read nested image payload", async () => ({
            content: [
              { type: "text", text: "Read nested image" },
              { type: "image", data: largeBase64, mimeType: "image/png" },
            ],
            structuredContent: nestedStructuredContent,
          })),
        ],
      },
    ]);

    const result = await tool.execute(`return await tools.fs.read();`);
    assert.equal(result.isError, undefined);
    assert.equal(result.content.length, 2);

    const textBlock = result.content[0] as { type: "text"; text: string };
    const imageBlock = result.content[1] as {
      type: "image";
      data: string;
      mimeType: string;
    };

    assert.equal(textBlock.type, "text");
    assert.equal(textBlock.text.includes("[output truncated]"), false);
    assert.equal(textBlock.text.includes(largeBase64), false);

    const parsed = JSON.parse(textBlock.text) as Record<string, unknown>;
    assert.deepEqual(parsed, {
      type: "image",
      mimeType: "image/png",
      note: "100x100",
      captured: true,
      index: 0,
    });
    assert.deepEqual(imageBlock, {
      type: "image",
      data: largeBase64,
      mimeType: "image/png",
    });
    assert.equal(structuredContent.data, largeBase64);

    const nestedResult = await tool.execute(
      `return await tools.fs.read_nested();`,
    );
    assert.equal(nestedResult.isError, undefined);
    assert.equal(nestedResult.content.length, 2);
    const nestedText = (
      nestedResult.content[0] as { type: "text"; text: string }
    ).text;
    assert.equal(nestedText.includes(largeBase64), false);
    assert.deepEqual(JSON.parse(nestedText), {
      meta: { label: "nested" },
      raw: {
        type: "image",
        mimeType: "image/png",
        captured: true,
        index: 0,
      },
      items: [
        {
          type: "image",
          mimeType: "image/png",
          note: "nested-note",
          captured: true,
          index: 0,
        },
      ],
    });
    assert.equal(nestedStructuredContent.raw, largeBase64);
    assert.equal(nestedStructuredContent.items[0]?.data, largeBase64);
  });

  it("raises default timeout to 120s and preserves structuredContent on tool errors", async () => {
    const { DEFAULT_TIMEOUT_MS } = await import("../dist/index.js");
    assert.equal(DEFAULT_TIMEOUT_MS, 120_000);
    const tool = createCodeModeTool([
      {
        name: "box",
        tools: [
          {
            name: "partial_fail",
            description: "Fails with structured partial data",
            inputSchema: { type: "object" },
            execute: async () => ({
              content: [{ type: "text", text: "Command exited with code 1" }],
              structuredContent: { exitCode: 1, partial: "stdout-here" },
              isError: true,
            }),
          },
        ],
      },
    ]);
    const res = await tool.execute("return await tools.box.partial_fail({});");
    assert.equal(res.isError, true);
    const out = res.content[0]?.type === "text" ? res.content[0].text : "";
    assert.match(out, /Command exited with code 1/);
    assert.doesNotMatch(out, /stdout-here/);
  });

  it("includes partial completed tool results when outer timeout fires", async () => {
    const tool = createCodeModeTool(
      [
        {
          name: "box",
          tools: [
            {
              name: "fast",
              description: "Fast call",
              inputSchema: { type: "object" },
              execute: async () => ({ content: [{ type: "text", text: "fast-ok" }] }),
            },
            {
              name: "slow",
              description: "Slow call",
              inputSchema: { type: "object" },
              execute: async (_args, signal) => {
                await new Promise((resolve) => setTimeout(resolve, 200));
                if (signal?.aborted) throw new Error("aborted");
                return { content: [{ type: "text", text: "late" }] };
              },
            },
          ],
        },
      ],
      { timeoutMs: 60 },
    );
    const res = await tool.execute("await tools.box.fast({}); return await tools.box.slow({});");
    assert.equal(res.isError, true);
    const out = res.content[0]?.type === "text" ? res.content[0].text : "";
    assert.match(out, /TimeoutExceeded/);
    assert.match(out, /Partial results before timeout:/);
    assert.match(out, /box\.fast: fast-ok/);
  });
});
