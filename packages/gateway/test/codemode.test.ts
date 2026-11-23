import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type {
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";
import {
  buildTools,
  loadUserDevices,
  renderCodeModeDescription,
  resolveDevice,
  serveMcp,
  summarizeCatalog,
  type Device,
  type UserDevices,
} from "../src/mcp/index.js";
import {
  connectDeviceChannel,
  createUser,
  getDeviceRow,
  registerDevice,
  waitForOnline,
} from "./helpers.js";

const BASE = "http://localhost:8787";

function makeTool(
  name: string,
  description: string,
  properties: Record<string, JsonObject> = {},
  required: string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    },
  };
}

function makeUserDevices(devices: Device[]): UserDevices {
  return {
    list: () => devices,
    resolve: (idOrName: string) => resolveDevice(devices, idOrName),
  };
}

async function mcpJsonRpc(
  devices: UserDevices,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const request = new Request(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  const response = await serveMcp(buildTools(devices), request, {
    token: "test-token",
    clientId: "test-client",
    scopes: [],
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describe("codemode MCP surface", () => {
  it("always exposes only the codemode tool even when zero devices are online", async () => {
    const offlineDevice: Device = {
      id: "dev-offline",
      name: "offline-box",
      platform: "linux",
      online: false,
      tools: [],
      async call() {
        return { content: [] };
      },
    };
    const emptyResponse = await mcpJsonRpc(makeUserDevices([]), "tools/list");
    const emptyTools = (
      emptyResponse.result as { tools: Array<{ name: string; description: string }> }
    ).tools;
    expect(emptyTools.map((t) => t.name)).toEqual(["codemode"]);
    expect(emptyTools[0]?.description).toContain("Online devices: none");

    const offlineResponse = await mcpJsonRpc(
      makeUserDevices([offlineDevice]),
      "tools/list",
    );
    const offlineTools = (
      offlineResponse.result as { tools: Array<{ name: string; description: string }> }
    ).tools;
    expect(offlineTools.map((t) => t.name)).toEqual(["codemode"]);
    expect(offlineTools[0]?.description).toContain("1 offline registered");
  });

  it("discovers per-device tools, namespaces, and ownership via devices() and search()", async () => {
    const devA: Device = {
      id: "id-a",
      name: "laptop",
      platform: "linux",
      online: true,
      tools: [
        makeTool("bash", "Run a shell command", { command: { type: "string" } }, ["command"]),
        makeTool("browse_tabs", "List open browser tabs"),
        makeTool("browse_execute", "Run JavaScript in a browser tab", { code: { type: "string" } }, ["code"]),
      ],
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    };
    const devB: Device = {
      id: "id-b",
      name: "server",
      platform: "linux",
      online: true,
      tools: [
        makeTool("bash", "Run a shell command", { command: { type: "string" } }, ["command"]),
        makeTool("read", "Read a file from disk", { path: { type: "string" } }, ["path"]),
      ],
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    };
    const devOffline: Device = {
      id: "id-c",
      name: "nas",
      platform: "linux",
      online: false,
      tools: [],
      async call() {
        return { content: [] };
      },
    };

    const [codemode] = buildTools(makeUserDevices([devA, devB, devOffline]));
    const result = await codemode!.handler(
      {
        code: `
          const all = devices();
          const browse = search("browser", { namespace: "browse" });
          const serverOnly = search("", { device: "server" });
          const paged = search({ limit: 2, offset: 1 });
          return { all, browse, serverOnly, paged };
        `,
      },
      new AbortController().signal,
    );

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(
      (result.content[0] as { type: "text"; text: string }).text,
    ) as {
      all: Array<{
        id: string;
        name: string;
        online: boolean;
        toolCount: number;
        namespaces: Record<string, number>;
      }>;
      browse: {
        items: Array<{
          name: string;
          namespace: string;
          expression: string;
          devices: Array<{ id: string; name: string }>;
        }>;
      };
      serverOnly: { items: Array<{ name: string }> };
      paged: { items: Array<{ name: string }>; total: number; next: { offset: number } | null };
    };

    expect(parsed.all).toHaveLength(3);
    expect(parsed.all.find((d) => d.id === "id-a")?.namespaces).toEqual({
      core: 1,
      browse: 2,
    });
    expect(parsed.all.find((d) => d.id === "id-c")?.online).toBe(false);
    expect(parsed.browse.items.map((item) => item.name).sort()).toEqual([
      "browse_execute",
      "browse_tabs",
    ]);
    expect(parsed.browse.items[0]?.devices).toEqual([
      { id: "id-a", name: "laptop", online: true },
    ]);
    expect(parsed.browse.items[0]?.expression).toMatch(/^device\("laptop"\)\.browse\./);
    expect(parsed.serverOnly.items.map((item) => item.name)).toEqual([
      "bash",
      "read",
    ]);
    expect(parsed.paged.items).toHaveLength(2);
    expect(parsed.paged.total).toBe(4);
    expect(parsed.paged.next).toEqual({ offset: 3 });
  });

  it("chains calls across two devices in one script using direct and nested namespace access", async () => {
    const writes: Array<{ path: string; content: string }> = [];
    const devA: Device = {
      id: "id-a",
      name: "alpha",
      platform: "linux",
      online: true,
      tools: [
        makeTool("bash", "Execute command", { command: { type: "string" } }, ["command"]),
        makeTool("browse_tabs", "List browser tabs"),
        makeTool("browse_status", "Get browser status"),
      ],
      async call(name, args): Promise<ToolCallResult> {
        if (name === "bash") {
          return {
            content: [{ type: "text", text: `out:${String(args.command)}` }],
          };
        }
        if (name === "browse_tabs") {
          return { content: [{ type: "text", text: "tab-1,tab-2" }] };
        }
        return { content: [{ type: "text", text: "connected" }] };
      },
    };
    const devB: Device = {
      id: "id-b",
      name: "beta",
      platform: "darwin",
      online: true,
      tools: [
        makeTool(
          "write",
          "Write file",
          { path: { type: "string" }, content: { type: "string" } },
          ["path", "content"],
        ),
      ],
      async call(name, args): Promise<ToolCallResult> {
        expect(name).toBe("write");
        writes.push({
          path: String(args.path),
          content: String(args.content),
        });
        return { content: [{ type: "text", text: "written" }] };
      },
    };

    const [codemode] = buildTools(makeUserDevices([devA, devB]));
    const result = await codemode!.handler(
      {
        code: `
          const a = device("alpha");
          const b = device("id-b");
          const raw = await a.bash({ command: "uname" });
          const tabs = await a.browse.tabs();
          const payload = raw.toUpperCase() + "|" + tabs;
          const ack = await b.write({ path: "/tmp/out.txt", content: payload });
          return { payload, ack };
        `,
      },
      new AbortController().signal,
    );

    expect(result.isError).toBeUndefined();
    expect(writes).toEqual([
      { path: "/tmp/out.txt", content: "OUT:UNAME|tab-1,tab-2" },
    ]);
    const parsed = JSON.parse(
      (result.content[0] as { type: "text"; text: string }).text,
    ) as { payload: string; ack: string };
    expect(parsed).toEqual({ payload: "OUT:UNAME|tab-1,tab-2", ack: "written" });
  });

  it("enforces maxToolCalls, propagates tool errors, and forwards AbortSignal", async () => {
    let observedAbort = false;
    const dev: Device = {
      id: "id-1",
      name: "worker",
      platform: "linux",
      online: true,
      tools: [
        makeTool("ping", "Ping"),
        makeTool("fail", "Always fail"),
        makeTool("hang", "Wait for abort"),
      ],
      async call(name, _args, signal): Promise<ToolCallResult> {
        if (name === "ping") {
          return { content: [{ type: "text", text: "pong" }] };
        }
        if (name === "fail") {
          return {
            content: [{ type: "text", text: "disk full" }],
            isError: true,
          };
        }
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
      },
    };

    const [limitedTool] = buildTools(makeUserDevices([dev]), {
      limits: { maxToolCalls: 2 },
    });
    const limitResult = await limitedTool!.handler(
      {
        code: `
          const d = device("worker");
          await d.ping();
          await d.ping();
          await d.ping();
        `,
      },
      new AbortController().signal,
    );
    expect(limitResult.isError).toBe(true);
    expect((limitResult.content[0] as { type: "text"; text: string }).text).toContain(
      "ToolCallLimitExceeded",
    );

    const errorResult = await limitedTool!.handler(
      {
        code: `
          const d = device("worker");
          await d.fail();
        `,
      },
      new AbortController().signal,
    );
    expect(errorResult.isError).toBe(true);
    expect((errorResult.content[0] as { type: "text"; text: string }).text).toContain(
      "disk full",
    );

    const controller = new AbortController();
    const pending = limitedTool!.handler(
      {
        code: `
          const d = device("worker");
          return await d.hang();
        `,
      },
      controller.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const abortResult = await pending;
    expect(abortResult.isError).toBe(true);
    expect(observedAbort).toBe(true);
  });

  it("passes image content blocks through without dumping base64 into text", async () => {
    const fakePngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const dev: Device = {
      id: "id-img",
      name: "desktop",
      platform: "linux",
      online: true,
      tools: [makeTool("screenshot", "Take a screenshot")],
      async call(): Promise<ToolCallResult> {
        return {
          content: [
            { type: "text", text: "captured 1x1" },
            { type: "image", data: fakePngBase64, mimeType: "image/png" },
          ],
        };
      },
    };

    const [codemode] = buildTools(makeUserDevices([dev]));
    const result = await codemode!.handler(
      {
        code: `
          const shot = await device("desktop").screenshot();
          return { shot };
        `,
      },
      new AbortController().signal,
    );

    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(2);
    const textBlock = result.content[0] as { type: "text"; text: string };
    const imageBlock = result.content[1] as {
      type: "image";
      data: string;
      mimeType: string;
    };
    expect(textBlock.type).toBe("text");
    expect(textBlock.text).not.toContain(fakePngBase64);
    expect(textBlock.text).toContain("captured 1x1");
    expect(imageBlock).toEqual({
      type: "image",
      data: fakePngBase64,
      mimeType: "image/png",
    });
  });

  it("renders complete vs partial catalog guidance accurately under budget", () => {
    const tools: ToolDefinition[] = [];
    for (let i = 0; i < 6; i++) {
      tools.push(
        makeTool(
          `alpha_op${i}`,
          `Perform alpha operation number ${i} with detailed arguments`,
          { target: { type: "string" }, count: { type: "number" } },
          ["target"],
        ),
        makeTool(
          `beta_op${i}`,
          `Perform beta operation number ${i} with detailed arguments`,
          { source: { type: "string" }, dryRun: { type: "boolean" } },
          ["source"],
        ),
      );
    }
    const dev: Device = {
      id: "id-cat",
      name: "workstation",
      platform: "linux",
      online: true,
      tools,
      async call() {
        return { content: [] };
      },
    };
    const userDevices = makeUserDevices([dev]);

    const completeSummary = summarizeCatalog(userDevices, { budget: 2_000 });
    expect(completeSummary.complete).toBe(true);
    const completeDesc = renderCodeModeDescription(userDevices, { budget: 2_000 });
    expect(completeDesc).toContain("The catalog is complete. Do not guess tool names.");
    expect(completeDesc).toContain("- alpha (6 tools)");
    expect(completeDesc).toContain("- beta (6 tools)");

    const partialSummary = summarizeCatalog(userDevices, { budget: 80 });
    expect(partialSummary.complete).toBe(false);
    const partialDesc = renderCodeModeDescription(userDevices, { budget: 80 });
    expect(partialDesc).toContain("The catalog is partial. Call search(...)");
    expect(partialDesc).toContain("shown)");
    expect(partialDesc).toContain("Examples:");
  });

  it("handles namespace collisions, Object.prototype keys, and cross-device nested/flat mismatch", async () => {
    const devA: Device = {
      id: "id-a",
      name: "alpha",
      platform: "linux",
      online: true,
      tools: [
        makeTool("foo", "Top-level foo"),
        makeTool("foo.bar", "Nested collision with foo"),
        makeTool("a.b", "Prefix collision leaf"),
        makeTool("a.b.c", "Prefix collision child"),
        makeTool("proto_toString", "Prototype key toString"),
        makeTool("proto_constructor", "Prototype key constructor"),
        makeTool("browse_tabs", "List tabs"),
        makeTool("browse_status", "Status"),
      ],
      async call(name): Promise<ToolCallResult> {
        return { content: [{ type: "text", text: `a:${name}` }] };
      },
    };
    const devB: Device = {
      id: "id-b",
      name: "beta",
      platform: "linux",
      online: true,
      tools: [makeTool("browse_tabs", "List tabs")],
      async call(name): Promise<ToolCallResult> {
        return { content: [{ type: "text", text: `b:${name}` }] };
      },
    };

    const userDevices = makeUserDevices([devA, devB]);
    const desc = renderCodeModeDescription(userDevices);
    expect(desc).toContain('device("alpha")["foo.bar"]');
    expect(desc).not.toContain('device("alpha").foo.bar');
    expect(desc).toContain('device("alpha")["a.b"]');
    expect(desc).toContain('device("alpha")["a.b.c"]');
    expect(desc).not.toContain('device("alpha").a.b(');
    expect(desc).toContain('device("<idOrName>").browse_tabs');
    expect(desc).not.toContain('device("<idOrName>").browse.tabs');

    const [codemode] = buildTools(userDevices);
    const result = await codemode!.handler(
      {
        code: `
          const searched = search("browse_tabs");
          const a = device("alpha");
          const b = device("beta");
          return {
            expr: searched.items[0].expression,
            foo: await a.foo(),
            fooBar: await a["foo.bar"](),
            ab: await a["a.b"](),
            abc: await a["a.b.c"](),
            protoToString: await a.proto.toString(),
            protoCtor: await a.proto.constructor(),
            tabsA: await a.browse_tabs(),
            tabsB: await b.browse_tabs(),
          };
        `,
      },
      new AbortController().signal,
    );

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(
      (result.content[0] as { type: "text"; text: string }).text,
    ) as Record<string, string>;
    expect(parsed).toEqual({
      expr: 'device("<idOrName>").browse_tabs',
      foo: "a:foo",
      fooBar: "a:foo.bar",
      ab: "a:a.b",
      abc: "a:a.b.c",
      protoToString: "a:proto_toString",
      protoCtor: "a:proto_constructor",
      tabsA: "a:browse_tabs",
      tabsB: "b:browse_tabs",
    });
  });

  it("enforces sandbox global isolation, timeoutMs, invalid limits, and maxOutputBytes", async () => {
    const dev: Device = {
      id: "id-iso",
      name: "iso",
      platform: "linux",
      online: true,
      tools: [makeTool("slow", "Slow tool")],
      async call(_name, _args, signal): Promise<ToolCallResult> {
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
      },
    };
    const userDevices = makeUserDevices([dev]);

    const [isoTool] = buildTools(userDevices);
    const isoResult = await isoTool!.handler(
      {
        code: `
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
        `,
      },
      new AbortController().signal,
    );
    expect(isoResult.isError).toBeUndefined();
    const isoParsed = JSON.parse(
      (isoResult.content[0] as { type: "text"; text: string }).text,
    ) as Record<string, boolean>;
    expect(isoParsed).toEqual({
      hasFetch: false,
      hasProcess: false,
      hasGlobalThis: false,
      hasEval: false,
      functionBlocked: true,
      newFunctionBlocked: true,
    });

    const [timeoutTool] = buildTools(userDevices, {
      limits: { timeoutMs: 30 },
    });
    const timeoutResult = await timeoutTool!.handler(
      { code: `return await device("iso").slow();` },
      new AbortController().signal,
    );
    expect(timeoutResult.isError).toBe(true);
    expect((timeoutResult.content[0] as { type: "text"; text: string }).text).toMatch(
      /TimeoutExceeded|timed out/i,
    );

    const [invalidLimitTool] = buildTools(userDevices, {
      limits: { timeoutMs: 0 },
    });
    const invalidLimitResult = await invalidLimitTool!.handler(
      { code: `return 1;` },
      new AbortController().signal,
    );
    expect(invalidLimitResult.isError).toBe(true);
    expect(
      (invalidLimitResult.content[0] as { type: "text"; text: string }).text,
    ).toContain("ExecutionFailure");

    const [outputLimitedTool] = buildTools(userDevices, {
      limits: { maxOutputBytes: 64 },
    });
    const outputResult = await outputLimitedTool!.handler(
      { code: `return "x".repeat(500);` },
      new AbortController().signal,
    );
    expect(outputResult.isError).toBeUndefined();
    const outText = (outputResult.content[0] as { type: "text"; text: string }).text;
    expect(outText.length).toBeLessThan(300);
    expect(outText).toContain("truncated");
  });

  it("supports multi-underscore and hyphenated tool names", async () => {
    const dev: Device = {
      id: "id-names",
      name: "box",
      platform: "linux",
      online: true,
      tools: [
        makeTool("chrome_devtools_take_screenshot", "Capture devtools screenshot"),
        makeTool("chrome_devtools_click", "Click element"),
        makeTool("my-tool", "Hyphenated custom tool"),
      ],
      async call(name): Promise<ToolCallResult> {
        return { content: [{ type: "text", text: `called:${name}` }] };
      },
    };
    const [codemode] = buildTools(makeUserDevices([dev]));
    const result = await codemode!.handler(
      {
        code: `
          const d = device("box");
          const found = search("my-tool");
          return {
            foundExpr: found.items[0].expression,
            nested: await d.chrome.devtools_take_screenshot(),
            direct: await d.chrome_devtools_click(),
            hyphen: await d["my-tool"](),
          };
        `,
      },
      new AbortController().signal,
    );
    expect(result.isError).toBeUndefined();
    expect(
      JSON.parse((result.content[0] as { type: "text"; text: string }).text),
    ).toEqual({
      foundExpr: 'device("box")["my-tool"]',
      nested: "called:chrome_devtools_take_screenshot",
      direct: "called:chrome_devtools_click",
      hyphen: "called:my-tool",
    });
  });
});

describe("codemode end-to-end over MCP and DeviceChannel", () => {
  it("routes /mcp tools/list and tools/call through sandbox and live Durable Object channels", async () => {
    const user = await createUser("codemode-e2e");
    const regA = await registerDevice(user.sessionToken, "e2e-alpha", "linux");
    const regB = await registerDevice(user.sessionToken, "e2e-beta", "linux");
    const rowA = await getDeviceRow(regA.id);
    const userId = rowA.owner_id;

    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const writtenOnB: Array<{ path: string; content: string }> = [];

    const wsA = await connectDeviceChannel(regA.id, {
      id: regA.id,
      name: regA.name,
      platform: regA.platform,
      tools: [
        makeTool("bash", "Execute bash command", { command: { type: "string" } }, ["command"]),
        makeTool("browse_screenshot", "Capture browser screenshot"),
        makeTool("browse_tabs", "List browser tabs"),
      ],
    });
    wsA.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      if (msg.call.name === "bash") {
        wsA.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: {
              content: [
                {
                  type: "text",
                  text: `ran:${String(msg.call.arguments?.command ?? "")}`,
                },
              ],
            },
          }),
        );
      } else if (msg.call.name === "browse_screenshot") {
        wsA.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: {
              content: [
                { type: "text", text: "screenshot-ok" },
                { type: "image", data: pngBase64, mimeType: "image/png" },
              ],
            },
          }),
        );
      }
    });

    const wsB = await connectDeviceChannel(regB.id, {
      id: regB.id,
      name: regB.name,
      platform: regB.platform,
      tools: [
        makeTool(
          "write",
          "Write file",
          { path: { type: "string" }, content: { type: "string" } },
          ["path", "content"],
        ),
      ],
    });
    wsB.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      if (msg.call.name === "write") {
        writtenOnB.push({
          path: String(msg.call.arguments?.path ?? ""),
          content: String(msg.call.arguments?.content ?? ""),
        });
        wsB.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: {
              content: [{ type: "text", text: "saved-on-beta" }],
            },
          }),
        );
      }
    });

    try {
      await waitForOnline(env.DEVICE_CHANNEL.getByName(regA.id), true);
      await waitForOnline(env.DEVICE_CHANNEL.getByName(regB.id), true);

      const loaded = await loadUserDevices(env, userId);

      const listResp = await mcpJsonRpc(loaded, "tools/list");
      const listedTools = (
        listResp.result as { tools: Array<{ name: string; description: string }> }
      ).tools;
      expect(listedTools.map((t) => t.name)).toEqual(["codemode"]);
      expect(listedTools[0]?.description).toContain("e2e-alpha");
      expect(listedTools[0]?.description).toContain("e2e-beta");

      const callResp = await mcpJsonRpc(loaded, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const devs = devices();
            const found = search("screenshot", { device: "e2e-alpha" });
            const out = await device("e2e-alpha").bash({ command: "hostname" });
            const shot = await device("e2e-alpha").browse.screenshot();
            const ack = await device("e2e-beta").write({
              path: "/tmp/e2e.txt",
              content: out.toUpperCase(),
            });
            return {
              onlineCount: devs.filter((d) => d.online).length,
              foundName: found.items[0].name,
              ack,
              shotText: shot.text,
            };
          `,
        },
      });

      const toolResult = callResp.result as {
        content: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        >;
        isError?: boolean;
      };
      expect(toolResult.isError).toBeUndefined();
      expect(toolResult.content).toHaveLength(2);
      const textBlock = toolResult.content[0] as { type: "text"; text: string };
      const imageBlock = toolResult.content[1] as {
        type: "image";
        data: string;
        mimeType: string;
      };
      expect(textBlock.text).not.toContain(pngBase64);
      expect(JSON.parse(textBlock.text)).toEqual({
        onlineCount: 2,
        foundName: "browse_screenshot",
        ack: "saved-on-beta",
        shotText: "screenshot-ok",
      });
      expect(imageBlock).toEqual({
        type: "image",
        data: pngBase64,
        mimeType: "image/png",
      });
      expect(writtenOnB).toEqual([
        { path: "/tmp/e2e.txt", content: "RAN:HOSTNAME" },
      ]);
    } finally {
      wsA.close();
      wsB.close();
    }
  });
});
