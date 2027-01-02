import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { JsonObject, ToolDefinition } from "@device-mcp/core";
import {
  buildTools,
  CODE_MODE_USAGE_HINT,
  createGatewaySkillsExtension,
  GATEWAY_INSTRUCTIONS,
  loadUserDevices,
  resolveDevice,
  serveMcp,
  skillEntryUri,
  skillFileUri,
  type Device,
  type UserDevices,
} from "../src/mcp/index.js";
import type { DeviceChannel } from "../src/deviceChannel.js";
import {
  connectDeviceChannel,
  createUser,
  getDeviceRow,
  registerDevice,
  waitForOnline,
} from "./helpers.js";

const BASE = "http://localhost:8787";

async function waitForPendingNotice(
  stub: DurableObjectStub<DeviceChannel>,
  want: boolean,
): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = await (
      stub as unknown as {
        snapshot(): Promise<{ info: unknown; notice: string | null } | null>;
      }
    )
      .snapshot()
      .catch(() => null);
    if ((state?.notice != null) === want) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`pending notice state ${want} timed out`);
}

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
  protocolVersion?: string,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const isModern = protocolVersion === "2026-07-28";
  const bodyParams = isModern
    ? {
        ...params,
        _meta: {
          ...((params._meta as Record<string, unknown> | undefined) ?? {}),
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }
    : params;
  const request = new Request(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(protocolVersion
        ? {
            "MCP-Protocol-Version": protocolVersion,
            ...(isModern ? { "Mcp-Method": method } : {}),
          }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: bodyParams,
    }),
  });
  const response = await serveMcp(
    {
      tools: buildTools(devices),
      skillsExtension: createGatewaySkillsExtension(devices, controller.signal),
    },
    request,
    {
      token: "test-token",
      clientId: "test-client",
      scopes: [],
    },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describe("codemode gateway MCP integration", () => {
  it("returns the static gateway guide in MCP initialize instructions", async () => {
    const dynamicDevice: Device = {
      id: "dynamic-device-id",
      name: "dynamic-device-name",
      platform: "linux",
      online: true,
      tools: [makeTool("dynamic_tool", "Dynamic tool")],
      async call() {
        return { content: [] };
      },
    };
    const response = await mcpJsonRpc(
      makeUserDevices([dynamicDevice]),
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-client", version: "0.0.1" },
      },
    );
    const result = response.result as { instructions?: string };
    expect(result.instructions).toBe(GATEWAY_INSTRUCTIONS);
    expect(result.instructions!.length).toBeLessThanOrEqual(1200);
    expect(result.instructions).toContain("tools.list_devices()");
    expect(result.instructions).toContain("search(query)");
    expect(result.instructions).toContain("search({ namespace })");
    expect(result.instructions).toContain("tools.<ns>.mcp_instructions({})");
    expect(result.instructions).toContain("tools.read_skill({ name })");
    expect(result.instructions).toContain("tools.list_skills()");
    expect(result.instructions).not.toContain("dynamic-device-name");
    expect(result.instructions).not.toContain("dynamic-device-id");
    expect(result.instructions).not.toContain("dynamic_tool");
  });

  it("includes the static usage hint in the codemode tool description", async () => {
    const response = await mcpJsonRpc(makeUserDevices([]), "tools/list");
    const description = (
      response.result as { tools: Array<{ name: string; description: string }> }
    ).tools[0]!.description;
    expect(CODE_MODE_USAGE_HINT.length).toBeLessThanOrEqual(250);
    expect(description).toContain(CODE_MODE_USAGE_HINT);
    expect(description).toContain("tools.list_devices()");
    expect(description).toContain(
      "Run plain JavaScript in a confined Code Mode runtime",
    );
    expect(description).toContain("Promise.allSettled");
  });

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
      emptyResponse.result as {
        tools: Array<{ name: string; description: string }>;
      }
    ).tools;
    expect(emptyTools.map((t) => t.name)).toEqual(["codemode"]);
    expect(emptyTools[0]?.description).toContain("tools.list_devices");

    const offlineCall = await mcpJsonRpc(
      makeUserDevices([offlineDevice]),
      "tools/call",
      {
        name: "codemode",
        arguments: {
          code: `return await tools.list_devices();`,
        },
      },
    );
    const result = offlineCall.result as {
      content: Array<{ type: "text"; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      devices: [
        {
          id: "dev-offline",
          name: "offline-box",
          platform: "linux",
          online: false,
          namespace: null,
          toolCount: 0,
          mcpServerCount: 0,
          skillCount: 0,
        },
      ],
    });
  });

  it("falls back to device id for dotted names, duplicate names, and name-vs-id collisions", async () => {
    const makeDev = (id: string, name: string): Device => ({
      id,
      name,
      platform: "linux",
      online: true,
      tools: [makeTool("ping", "Ping device")],
      async call() {
        return { content: [{ type: "text", text: `pong:${id}` }] };
      },
    });

    const devices = makeUserDevices([
      makeDev("id-dot-1", "macbook.local"),
      makeDev("id-dot-2", "a..b"),
      makeDev("dup-1", "shared"),
      makeDev("dup-2", "shared"),
      makeDev("id-collider", "dup-1"),
    ]);

    const callResp = await mcpJsonRpc(devices, "tools/call", {
      name: "codemode",
      arguments: {
        code: `
          const { devices } = await tools.list_devices();
          const p1 = await tools["id-dot-1"].ping();
          const p2 = await tools["id-dot-2"].ping();
          const d1 = await tools["dup-1"].ping();
          const d2 = await tools["dup-2"].ping();
          const col = await tools["id-collider"].ping();
          return {
            namespaces: Object.fromEntries(devices.map((d) => [d.id, d.namespace])),
            results: [p1, p2, d1, d2, col],
          };
        `,
      },
    });

    const result = callResp.result as {
      content: Array<{ type: "text"; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      namespaces: {
        "id-dot-1": "id-dot-1",
        "id-dot-2": "id-dot-2",
        "dup-1": "dup-1",
        "dup-2": "dup-2",
        "id-collider": "id-collider",
      },
      results: [
        "pong:id-dot-1",
        "pong:id-dot-2",
        "pong:dup-1",
        "pong:dup-2",
        "pong:id-collider",
      ],
    });
  });

  it("routes /mcp tools/list and tools/call through sandbox and live Durable Object channels", async () => {
    const user = await createUser("codemode-e2e");
    const regA = await registerDevice(user.sessionToken, "e2e-alpha", "linux");
    const regB = await registerDevice(user.sessionToken, "e2e-beta", "linux");
    const rowA = await getDeviceRow(regA.id);
    const userId = rowA.owner_id;

    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const writtenOnB: Array<{ path: string; content: string }> = [];

    const wsA = await connectDeviceChannel(regA.id, {
      id: regA.id,
      name: regA.name,
      platform: regA.platform,
      tools: [
        makeTool("bash", "Execute bash command", { command: { type: "string" } }, [
          "command",
        ]),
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
        listResp.result as {
          tools: Array<{ name: string; description: string }>;
        }
      ).tools;
      expect(listedTools.map((t) => t.name)).toEqual(["codemode"]);
      expect(listedTools[0]?.description).toContain('tools["e2e-alpha"].bash');
      expect(listedTools[0]?.description).toContain('tools["e2e-beta"].write');

      const callResp = await mcpJsonRpc(loaded, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const { devices } = await tools.list_devices();
            const found = search({ query: "screenshot", namespace: "e2e-alpha" });
            const out = await tools["e2e-alpha"].bash({ command: "hostname" });
            const shot = await tools["e2e-alpha"].browse_screenshot();
            const ack = await tools["e2e-beta"].write({
              path: "/tmp/e2e.txt",
              content: out.toUpperCase(),
            });
            return {
              onlineCount: devices.filter((d) => d.online).length,
              foundPath: found.items[0].path,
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
        foundPath: 'tools["e2e-alpha"].browse_screenshot',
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

  it("pins and executes mcp_instructions in the catalog and search even when the catalog is partial", async () => {
    const calls: Array<{ name: string; args: JsonObject }> = [];
    const manyTools = Array.from({ length: 120 }, (_, index) =>
      makeTool(
        `device_capability_${index}`,
        `Long capability description number ${index} for catalog budget pressure`,
        { value: { type: "string" } },
        ["value"],
      ),
    );
    const dev: Device = {
      id: "dev-guides",
      name: "workstation",
      platform: "linux",
      online: true,
      tools: [...manyTools],
      mcpServers: [
        {
          name: "browse",
          hasInstructions: true,
          instructionsSummary: "Browse guide",
          tools: [],
        },
      ],
      async call(name, args) {
        calls.push({ name, args });
        return { content: [{ type: "text", text: "unexpected" }] };
      },
      async readMcpInstructions(server) {
        calls.push({ name: "mcp_instructions", args: { server } });
        return { content: [{ type: "text", text: "browse full guide" }] };
      },
    };

    const response = await mcpJsonRpc(makeUserDevices([dev]), "tools/list");
    const description = (
      response.result as { tools: Array<{ name: string; description: string }> }
    ).tools[0]!.description;
    expect(description).toContain("The catalog is partial.");
    expect(description).toContain("tools.workstation.mcp_instructions(");
    expect(description).toContain("Local MCP server guides on this device");

    const callResp = await mcpJsonRpc(makeUserDevices([dev]), "tools/call", {
      name: "codemode",
      arguments: {
        code: `
          const found = search({ query: "mcp_instructions", namespace: "workstation" });
          const list = await tools.workstation.mcp_instructions({});
          const full = await tools.workstation.mcp_instructions({ server: "browse" });
          return {
            foundPath: found.items[0].path,
            list,
            full,
          };
        `,
      },
    });
    const result = callResp.result as {
      content: Array<{ type: "text"; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      foundPath: "tools.workstation.mcp_instructions",
      list: {
        servers: [
          {
            name: "browse",
            hasInstructions: true,
            summary: "Browse guide",
          },
        ],
      },
      full: "browse full guide",
    });
    expect(calls).toEqual([
      { name: "mcp_instructions", args: { server: "browse" } },
    ]);
  });

  it("pins bash, read, edit, and write ahead of other tools and compacts multi-line JSDoc in tools/list", async () => {
    const dev: Device = {
      id: "dev-1",
      name: "workstation",
      platform: "linux",
      online: true,
      tools: [
        makeTool(
          "alpha_tool",
          "Alphabetically first non-pinned tool",
          {
            query: {
              type: "string",
              description: "Verbose alpha description\nSecond line of JSDoc",
            },
          },
          ["query"],
        ),
        makeTool(
          "browse_execute",
          "Run browser script",
          {
            code: {
              type: "string",
              description: "Verbose browser description\nMore JSDoc lines",
            },
          },
          ["code"],
        ),
        makeTool("write", "Write file", { path: { type: "string" } }, ["path"]),
        makeTool("read", "Read file", { path: { type: "string" } }, ["path"]),
        makeTool("edit", "Edit file", { path: { type: "string" } }, ["path"]),
        makeTool("bash", "Run bash", { command: { type: "string" } }, [
          "command",
        ]),
      ],
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    };

    const response = await mcpJsonRpc(makeUserDevices([dev]), "tools/list");
    const description = (
      response.result as { tools: Array<{ name: string; description: string }> }
    ).tools[0]!.description;

    const bashIdx = description.indexOf("tools.workstation.bash(");
    const editIdx = description.indexOf("tools.workstation.edit(");
    const readIdx = description.indexOf("tools.workstation.read(");
    const writeIdx = description.indexOf("tools.workstation.write(");
    const alphaIdx = description.indexOf("tools.workstation.alpha_tool(");
    const browseIdx = description.indexOf("tools.workstation.browse_execute(");

    expect(bashIdx).toBeGreaterThan(-1);
    expect(editIdx).toBeGreaterThan(bashIdx);
    expect(readIdx).toBeGreaterThan(editIdx);
    expect(writeIdx).toBeGreaterThan(readIdx);
    expect(alphaIdx).toBeGreaterThan(writeIdx);
    expect(browseIdx).toBeGreaterThan(alphaIdx);

    expect(description).not.toContain("Verbose alpha description");
    expect(description).not.toContain("Verbose browser description");
    expect(description).toContain(
      "tools.workstation.browse_execute({ code: string }): Promise<unknown>",
    );
  });

  it("serves updated tools after hostChanged and surfaces a one-shot catalog notice", async () => {
    const user = await createUser("codemode-reload");
    const reg = await registerDevice(user.sessionToken, "reload-host", "linux");
    const row = await getDeviceRow(reg.id);
    const userId = row.owner_id;
    const receivedCalls: Array<{ name: string; args: JsonObject }> = [];
    const ws = await connectDeviceChannel(reg.id, {
      id: reg.id,
      name: reg.name,
      platform: reg.platform,
      tools: [makeTool("old_tool", "Old tool")],
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      receivedCalls.push({ name: msg.call.name, args: msg.call.arguments });
      if (msg.call.name === "fresh_tool") {
        ws.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: {
              content: [
                {
                  type: "text",
                  text: `fresh:${String(msg.call.arguments?.value ?? "")}`,
                },
              ],
            },
          }),
        );
      }
    });
    try {
      const stub = env.DEVICE_CHANNEL.getByName(reg.id);
      await waitForOnline(stub, true);
      const before = await loadUserDevices(env, userId);
      expect(before.list()[0]?.tools.map((tool) => tool.name)).toEqual([
        "old_tool",
      ]);
      expect(before.notices?.() ?? []).toEqual([]);
      ws.send(
        JSON.stringify({
          type: "hostChanged",
          info: {
            id: reg.id,
            name: reg.name,
            platform: reg.platform,
            tools: [
              makeTool("fresh_tool", "Fresh tool", { value: { type: "string" } }, [
                "value",
              ]),
            ],
          },
        }),
      );
      await waitForPendingNotice(stub, true);
      const loaded = await loadUserDevices(env, userId);
      expect(loaded.list()[0]?.tools.map((tool) => tool.name)).toEqual([
        "fresh_tool",
      ]);
      expect(loaded.notices?.().length).toBe(1);

      const listResp = await mcpJsonRpc(loaded, "tools/list");
      const description = (
        listResp.result as {
          tools: Array<{ name: string; description: string }>;
        }
      ).tools[0]!.description;
      expect(description).toContain('tools["reload-host"].fresh_tool');

      const callResp = await mcpJsonRpc(loaded, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const { devices } = await tools.list_devices();
            const out = await tools["reload-host"].fresh_tool({ value: "ready" });
            return { toolCount: devices[0].toolCount, out };
          `,
        },
      });
      const result = callResp.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(2);
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        toolCount: 1,
        out: "fresh:ready",
      });
      expect(result.content[1]!.text).toContain(
        'Catalog changed: device "reload-host" updated',
      );
      expect(result.content[1]!.text).toContain("await tools.list_devices()");
      expect(result.content[1]!.text).toContain(
        'search({ namespace: "reload-host" })',
      );
      expect(result.content[1]!.text).not.toContain("mcp_instructions");
      expect(receivedCalls).toEqual([
        { name: "fresh_tool", args: { value: "ready" } },
      ]);

      const nextLoaded = await loadUserDevices(env, userId);
      expect(nextLoaded.notices?.() ?? []).toEqual([]);
      const nextResp = await mcpJsonRpc(nextLoaded, "tools/call", {
        name: "codemode",
        arguments: { code: "return 1;" },
      });
      const nextResult = nextResp.result as {
        content: Array<{ type: "text"; text: string }>;
      };
      expect(nextResult.content).toHaveLength(1);
    } finally {
      ws.close();
    }
  });

  it("suppresses catalog notice hints when disabled while updated tools remain usable", async () => {
    let cleared = false;
    const device: Device = {
      id: "dev-reload",
      name: "workstation",
      platform: "linux",
      online: true,
      tools: [
        makeTool("fresh_tool", "Fresh tool", { value: { type: "string" } }, [
          "value",
        ]),
      ],
      async call(name, args) {
        return {
          content: [
            { type: "text", text: `${name}:${String(args.value ?? "")}` },
          ],
        };
      },
    };
    const devices: UserDevices = {
      list: () => [device],
      resolve: (identifier) => resolveDevice([device], identifier),
      notices: () => [
        {
          device,
          clear: async () => {
            cleared = true;
          },
        },
      ],
    };
    const tool = buildTools(devices, { catalogNotices: false })[0]!;
    expect(tool.description).toContain("tools.workstation.fresh_tool");
    const result = await tool.handler(
      {
        code: `
          const { devices } = await tools.list_devices();
          const out = await tools.workstation.fresh_tool({ value: "ready" });
          return { toolCount: devices[0].toolCount, out };
        `,
      },
      new AbortController().signal,
    );
    expect(result.content).toHaveLength(1);
    const first = result.content[0]!;
    expect(first.type).toBe("text");
    if (first.type !== "text") return;
    expect(JSON.parse(first.text)).toEqual({
      toolCount: 1,
      out: "fresh_tool:ready",
    });
    expect(cleared).toBe(true);
  });

  it("caps, sorts, sanitizes, and conditionally mentions mcp_instructions in notices", async () => {
    const longName =
      "this-is-a-very-long-device-name-that-would-have-been-truncated";
    const cleared: string[] = [];
    const makeChangedDevice = (
      id: string,
      name: string,
      withInstructions: boolean,
    ): Device => ({
      id,
      name,
      platform: "linux",
      online: true,
      tools: [makeTool("ping", "Ping")],
      mcpServers: withInstructions
        ? [{ name: "docs", hasInstructions: true, tools: [] }]
        : [],
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    const makeNotices = (devices: Device[]) => devices.map((device) => ({
      device,
      clear: async () => {
        cleared.push(device.id);
      },
    }));
    const devices: UserDevices = {
      list: () => [
        makeChangedDevice("d-z", "zulu", false),
        makeChangedDevice("d-long", longName, true),
        makeChangedDevice("d-b", "bravo", false),
        makeChangedDevice("d-a", "alpha", true),
      ],
      resolve: (identifier) =>
        resolveDevice(
          [
            makeChangedDevice("d-z", "zulu", false),
            makeChangedDevice("d-long", longName, true),
            makeChangedDevice("d-b", "bravo", false),
            makeChangedDevice("d-a", "alpha", true),
          ],
          identifier,
        ),
    };
    const listed = devices.list();
    devices.notices = () => makeNotices(listed);
    const tool = buildTools(devices)[0]!;
    const result = await tool.handler(
      { code: "return 1;" },
      new AbortController().signal,
    );
    expect(result.content).toHaveLength(2);
    const text =
      result.content[1]!.type === "text" ? result.content[1]!.text : "";
    expect(text).toContain("await tools.list_devices()");
    expect(text).toContain(
      'Catalog changed: device "alpha" updated (now 1 tool).',
    );
    expect(text).toContain(
      'Catalog changed: device "bravo" updated (now 1 tool).',
    );
    expect(text).toContain(
      `Catalog changed: device ${JSON.stringify(longName.slice(0, 45) + "...")} updated`,
    );
    expect(text).not.toContain('"zulu"');
    expect(text).toContain("1 more device(s) updated");
    expect(text).toContain("tools.alpha.mcp_instructions({})");
    expect(text).toContain(
      `tools[${JSON.stringify(longName)}].mcp_instructions({})`,
    );
    expect(text).not.toContain("tools.bravo.mcp_instructions");
    expect(cleared.sort()).toEqual(["d-a", "d-b", "d-long"]);
  });

  it("enforces per-device MCP server visibility across tools/list, search, calls, mcp_instructions, and legacy devices", async () => {
    const user = await createUser("mcp-visibility");
    const reg = await registerDevice(user.sessionToken, "vis-host", "linux");
    const legacy = await registerDevice(
      user.sessionToken,
      "legacy-host",
      "linux",
    );
    const row = await getDeviceRow(reg.id);
    const userId = row.owner_id;
    const hostCalls: Array<{ name: string; args: JsonObject }> = [];

    const ws = await connectDeviceChannel(reg.id, {
      id: reg.id,
      name: reg.name,
      platform: reg.platform,
      tools: [
        makeTool("bash", "Run bash", { command: { type: "string" } }, [
          "command",
        ]),
        makeTool(
          "mcp_instructions",
          "Local MCP server guides on this device (alpha, beta). Call {} to list servers, {server} to read instructions.",
          { server: { type: "string" } },
        ),
        makeTool("alpha_ping", "Alpha ping tool"),
        makeTool("beta_secret", "Beta secret tool"),
      ],
      mcpServers: [
        {
          name: "alpha",
          title: "Alpha",
          hasInstructions: true,
          instructionsSummary: "Alpha summary",
          tools: ["alpha_ping"],
        },
        {
          name: "beta",
          title: "Beta",
          hasInstructions: true,
          instructionsSummary: "Beta summary",
          tools: ["beta_secret"],
        },
      ],
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      hostCalls.push({ name: msg.call.name, args: msg.call.arguments });
      if (msg.call.name === "bash") {
        ws.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: { content: [{ type: "text", text: "bash-ok" }] },
          }),
        );
      } else if (msg.call.name === "mcp_instructions") {
        const server = msg.call.arguments.server;
        ws.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: {
              content: [{ type: "text", text: `guide:${String(server ?? "")}` }],
            },
          }),
        );
      } else if (msg.call.name === "beta_secret") {
        ws.send(
          JSON.stringify({
            type: "result",
            id: msg.call.id,
            result: { content: [{ type: "text", text: "beta-ok" }] },
          }),
        );
      }
    });

    const wsLegacy = await connectDeviceChannel(legacy.id, {
      id: legacy.id,
      name: legacy.name,
      platform: legacy.platform,
      tools: [makeTool("legacy_ping", "Legacy ping")],
    });
    wsLegacy.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      wsLegacy.send(
        JSON.stringify({
          type: "result",
          id: msg.call.id,
          result: { content: [{ type: "text", text: "legacy-ok" }] },
        }),
      );
    });

    const stub = env.DEVICE_CHANNEL.getByName(reg.id);
    const legacyStub = env.DEVICE_CHANNEL.getByName(legacy.id);
    try {
      await waitForOnline(stub, true);
      await waitForOnline(legacyStub, true);

      const initialDevices = await loadUserDevices(env, userId);
      const initialList = await mcpJsonRpc(initialDevices, "tools/list");
      const initialDesc = (
        initialList.result as {
          tools: Array<{ name: string; description: string }>;
        }
      ).tools[0]!.description;
      expect(initialDesc).toContain("alpha_ping");
      expect(initialDesc).toContain("beta_secret");
      expect(initialDesc).toContain("(alpha, beta)");

      const disableBeta = await SELF.fetch(
        `${BASE}/api/devices/${reg.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${user.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "beta", enabled: false }),
        },
      );
      expect(disableBeta.status).toBe(200);
      await waitForPendingNotice(stub, true);

      const filteredDevices = await loadUserDevices(env, userId);
      const filteredList = await mcpJsonRpc(filteredDevices, "tools/list");
      const filteredDesc = (
        filteredList.result as {
          tools: Array<{ name: string; description: string }>;
        }
      ).tools[0]!.description;
      expect(filteredDesc).toContain("alpha_ping");
      expect(filteredDesc).not.toContain("beta_secret");
      expect(filteredDesc).toContain(
        "Local MCP server guides on this device (alpha).",
      );
      expect(filteredDesc).not.toContain("beta");

      const inspectResp = await mcpJsonRpc(filteredDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const { devices } = await tools.list_devices();
            const vis = devices.find((d) => d.id === ${JSON.stringify(reg.id)});
            const foundBeta = search({ query: "beta", namespace: "vis-host" });
            const listGuides = await tools["vis-host"].mcp_instructions({});
            const alphaGuide = await tools["vis-host"].mcp_instructions({ server: "alpha" });
            const legacyOut = await tools["legacy-host"].legacy_ping({});
            return { toolCount: vis.toolCount, betaHits: foundBeta.items.length, listGuides, alphaGuide, legacyOut };
          `,
        },
      });
      const inspectResult = inspectResp.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(inspectResult.isError).toBeUndefined();
      expect(inspectResult.content).toHaveLength(2);
      expect(JSON.parse(inspectResult.content[0]!.text)).toEqual({
        toolCount: 2,
        betaHits: 0,
        listGuides: {
          servers: [
            {
              name: "alpha",
              title: "Alpha",
              hasInstructions: true,
              summary: "Alpha summary",
            },
          ],
        },
        alphaGuide: "guide:alpha",
        legacyOut: "legacy-ok",
      });
      expect(inspectResult.content[1]!.text).toContain("now 2 tools");
      expect(hostCalls).toEqual([
        { name: "mcp_instructions", args: { server: "alpha" } },
      ]);

      hostCalls.length = 0;
      const blockedBetaCall = await mcpJsonRpc(filteredDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return await tools["vis-host"].beta_secret({});`,
        },
      });
      const blockedBetaResult = blockedBetaCall.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(blockedBetaResult.isError).toBe(true);
      expect(blockedBetaResult.content[0]!.text).toMatch(/UnknownTool|not_found/);

      const blockedBetaGuide = await mcpJsonRpc(filteredDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return await tools["vis-host"].mcp_instructions({ server: "beta" });`,
        },
      });
      const blockedBetaGuideResult = blockedBetaGuide.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(blockedBetaGuideResult.isError).toBe(true);
      expect(blockedBetaGuideResult.content[0]!.text).toContain(
        'Unknown MCP server "beta". Known servers: alpha.',
      );
      expect(hostCalls).toEqual([]);

      const disableAlpha = await SELF.fetch(
        `${BASE}/api/devices/${reg.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${user.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "alpha", enabled: false }),
        },
      );
      expect(disableAlpha.status).toBe(200);

      const allHiddenDevices = await loadUserDevices(env, userId);
      const allHiddenList = await mcpJsonRpc(allHiddenDevices, "tools/list");
      const allHiddenDesc = (
        allHiddenList.result as {
          tools: Array<{ name: string; description: string }>;
        }
      ).tools[0]!.description;
      expect(allHiddenDesc).not.toContain('tools["vis-host"].mcp_instructions');
      expect(allHiddenDesc).toContain('tools["vis-host"].bash');

      const bashResp = await mcpJsonRpc(allHiddenDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return await tools["vis-host"].bash({ command: "echo hi" });`,
        },
      });
      const bashResult = bashResp.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(bashResult.isError).toBeUndefined();
      expect(bashResult.content[0]!.text).toBe("bash-ok");

      const enableBeta = await SELF.fetch(
        `${BASE}/api/devices/${reg.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${user.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "beta", enabled: true }),
        },
      );
      expect(enableBeta.status).toBe(200);

      const reenabledDevices = await loadUserDevices(env, userId);
      const reenabledResp = await mcpJsonRpc(reenabledDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const out = await tools["vis-host"].beta_secret({});
            const guide = await tools["vis-host"].mcp_instructions({ server: "beta" });
            return { out, guide };
          `,
        },
      });
      const reenabledResult = reenabledResp.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(reenabledResult.isError).toBeUndefined();
      expect(JSON.parse(reenabledResult.content[0]!.text)).toEqual({
        out: "beta-ok",
        guide: "guide:beta",
      });
    } finally {
      ws.close();
      wsLegacy.close();
    }
  });

  it("exposes skills over both SEP-2640 and Code Mode with visibility enforcement and pagination", async () => {
    const user = await createUser("skills-e2e");
    const regA = await registerDevice(user.sessionToken, "alpha", "linux");
    const regB = await registerDevice(user.sessionToken, "beta", "darwin");
    const rowA = await getDeviceRow(regA.id);
    const userId = rowA.owner_id;
    const digest = `sha256:${"a".repeat(64)}`;
    const longBody = "X".repeat(20_000);
    const skillFiles = {
      "SKILL.md": `# Code Review\n${longBody}`,
      "references/checklist.md": "Check edge cases.",
    };
    const alphaSkills = [
      {
        name: "code-review",
        description: "Review changes carefully.",
        frontmatter: {
          name: "code-review",
          description: "Review changes carefully.",
          license: "MIT",
        },
        baseDir: "/home/dev/.config/device-mcp/skills/code-review",
        files: [
          { path: "SKILL.md", size: skillFiles["SKILL.md"].length, digest },
          {
            path: "references/checklist.md",
            size: skillFiles["references/checklist.md"].length,
            digest,
          },
        ],
      },
      {
        name: "shared-skill",
        description: "Shared alpha skill.",
        frontmatter: {
          name: "shared-skill",
          description: "Shared alpha skill.",
        },
        baseDir: "/home/dev/.config/device-mcp/skills/shared-skill",
        files: [{ path: "SKILL.md", size: 12, digest }],
      },
    ];
    const betaSkills = [
      {
        name: "shared-skill",
        description: "Shared beta skill.",
        frontmatter: {
          name: "shared-skill",
          description: "Shared beta skill.",
        },
        baseDir: "/Users/dev/.config/device-mcp/skills/shared-skill",
        files: [{ path: "SKILL.md", size: 11, digest }],
      },
    ];
    const wsA = await connectDeviceChannel(regA.id, {
      id: regA.id,
      name: "alpha",
      platform: "linux",
      tools: [makeTool("bash", "Run shell command")],
      skills: alphaSkills,
    });
    const wsB = await connectDeviceChannel(regB.id, {
      id: regB.id,
      name: "beta",
      platform: "darwin",
      tools: [makeTool("bash", "Run shell command")],
      skills: betaSkills,
    });
    const wireA = (msg: {
      type: string;
      call?: { id: string; name: string; arguments: JsonObject };
    }) => {
      if (msg.type !== "call" || !msg.call) return;
      const skill = String(msg.call.arguments.skill ?? "");
      const filePath = String(msg.call.arguments.path ?? "");
      const content =
        skill === "code-review"
          ? skillFiles[filePath as keyof typeof skillFiles]
          : "shared-alpha";
      wsA.send(
        JSON.stringify({
          type: "result",
          id: msg.call.id,
          result: {
            content: [{ type: "text", text: content ?? "" }],
            structuredContent: {
              skill,
              path: filePath,
              content: content ?? "",
              encoding: "utf8",
              mimeType: "text/markdown",
              size: (content ?? "").length,
              digest,
            },
          },
        }),
      );
    };
    wsA.addEventListener("message", (event) => {
      wireA(JSON.parse(String(event.data)));
    });
    wsB.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        type: string;
        call?: { id: string; name: string; arguments: JsonObject };
      };
      if (msg.type !== "call" || !msg.call) return;
      wsB.send(
        JSON.stringify({
          type: "result",
          id: msg.call.id,
          result: {
            content: [{ type: "text", text: "shared-beta" }],
            structuredContent: {
              skill: String(msg.call.arguments.skill ?? ""),
              path: String(msg.call.arguments.path ?? ""),
              content: "shared-beta",
              encoding: "utf8",
              mimeType: "text/markdown",
              size: 11,
              digest,
            },
          },
        }),
      );
    });
    try {
      const stubA = env.DEVICE_CHANNEL.getByName(regA.id);
      const stubB = env.DEVICE_CHANNEL.getByName(regB.id);
      await Promise.all([waitForOnline(stubA, true), waitForOnline(stubB, true)]);

      const devices = await loadUserDevices(env, userId);

      const initResp = await mcpJsonRpc(devices, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-client", version: "0.0.1" },
      });
      const initCaps = (
        initResp.result as {
          capabilities?: { extensions?: Record<string, unknown> };
        }
      ).capabilities;
      expect(initCaps?.extensions).toHaveProperty("io.modelcontextprotocol/skills");

      const listResp = await mcpJsonRpc(devices, "tools/list");
      const desc = (
        listResp.result as { tools: Array<{ description: string }> }
      ).tools[0]!.description;
      expect(desc).toContain("## Available skills");
      expect(desc).toContain("- code-review (alpha) - Review changes carefully.");
      expect(desc).toContain("tools.list_skills(");
      expect(desc).toContain("tools.read_skill(");

      const legacyProtoList = await mcpJsonRpc(devices, "skills/list", {});
      const legacyProtoListResult = legacyProtoList.result as {
        skills: Array<{ uri: string; frontmatter: Record<string, unknown> }>;
      };
      expect(legacyProtoListResult.skills.map((s) => s.uri)).toEqual(
        [
          skillEntryUri(regA.id, "code-review"),
          skillEntryUri(regA.id, "shared-skill"),
          skillEntryUri(regB.id, "shared-skill"),
        ].sort(),
      );

      const protoList = await mcpJsonRpc(devices, "skills/list", {}, "2026-07-28");
      const protoListResult = protoList.result as {
        cacheScope: string;
        ttlMs: number;
        skills: Array<{ uri: string; frontmatter: Record<string, unknown> }>;
      };
      expect(protoListResult.cacheScope).toBe("private");
      expect(protoListResult.ttlMs).toBe(60_000);
      expect(protoListResult.skills.map((s) => s.uri)).toEqual(
        [
          skillEntryUri(regA.id, "code-review"),
          skillEntryUri(regA.id, "shared-skill"),
          skillEntryUri(regB.id, "shared-skill"),
        ].sort(),
      );

      const protoGet = await mcpJsonRpc(devices, "skills/get", {
        uri: skillEntryUri(regA.id, "code-review"),
      });
      expect(
        (protoGet.result as { skill: { frontmatter: { license: string } } })
          .skill.frontmatter.license,
      ).toBe("MIT");

      const protoRead = await mcpJsonRpc(devices, "resources/read", {
        uri: skillFileUri(regA.id, "code-review", "references/checklist.md"),
      });
      expect(
        (
          protoRead.result as {
            contents: Array<{ text: string; uri: string }>;
          }
        ).contents[0]?.text,
      ).toBe("Check edge cases.");

      const cmResp = await mcpJsonRpc(devices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const { devices } = await tools.list_devices();
            const { skills } = await tools.list_skills({ query: "review" });
            const page1 = await tools.read_skill({ name: "code-review", limit: 100 });
            const page2 = await tools.read_skill({ name: "code-review", offset: 100, limit: 50 });
            const ref = await tools.read_skill({ name: "code-review", file: "references/checklist.md" });
            const betaShared = await tools.read_skill({ name: "shared-skill", device: "beta" });
            return {
              alphaSkillCount: devices.find((d) => d.name === "alpha").skillCount,
              listed: skills.map((s) => s.name),
              page1Truncated: page1.truncated,
              nextOffset: page1.nextOffset,
              page2Len: page2.content.length,
              ref: ref.content,
              betaShared: betaShared.content,
            };
          `,
        },
      });
      const cmResult = cmResp.result as {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      };
      expect(cmResult.isError).toBeUndefined();
      expect(JSON.parse(cmResult.content[0]!.text)).toEqual({
        alphaSkillCount: 2,
        listed: ["code-review"],
        page1Truncated: true,
        nextOffset: 100,
        page2Len: 50,
        ref: "Check edge cases.",
        betaShared: "shared-beta",
      });

      const ambigResp = await mcpJsonRpc(devices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return await tools.read_skill({ name: "shared-skill" });`,
        },
      });
      expect((ambigResp.result as { isError?: boolean }).isError).toBe(true);
      expect(
        (ambigResp.result as { content: Array<{ text: string }> }).content[0]!.text,
      ).toContain("exists on multiple devices");

      const disableRes = await SELF.fetch(
        `${BASE}/api/devices/${regA.id}/skills`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${user.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "code-review", enabled: false }),
        },
      );
      expect(disableRes.status).toBe(200);

      const hiddenDevices = await loadUserDevices(env, userId);
      const hiddenList = await mcpJsonRpc(hiddenDevices, "skills/list", {});
      expect(
        (
          hiddenList.result as { skills: Array<{ uri: string }> }
        ).skills.some((s) => s.uri === skillEntryUri(regA.id, "code-review")),
      ).toBe(false);
      const hiddenRead = await mcpJsonRpc(hiddenDevices, "resources/read", {
        uri: skillFileUri(regA.id, "code-review", "SKILL.md"),
      });
      expect(hiddenRead).toHaveProperty("error");
      const hiddenCm = await mcpJsonRpc(hiddenDevices, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return await tools.read_skill({ name: "code-review" });`,
        },
      });
      expect((hiddenCm.result as { isError?: boolean }).isError).toBe(true);
    } finally {
      wsA.close();
      wsB.close();
    }
  });

  it("does not crash in buildTools catch block when activity is undefined", async () => {
    const tool = buildTools(makeUserDevices([]))[0]!;
    const result = await tool.handler(
      { code: "return 1;" },
      new AbortController().signal,
    );
    expect(result.isError).toBeUndefined();
    const brokenDevices: UserDevices = {
      list: () => {
        throw new Error("boom");
      },
      resolve: () => {
        throw new Error("boom");
      },
    };
    expect(() => buildTools(brokenDevices)).toThrow("boom");
  });
});
