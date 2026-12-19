import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type { DeviceInfo, JsonObject, ToolDefinition } from "@device-mcp/core";
import {
  buildTools,
  loadUserDevices,
  resolveDevice,
  serveMcp,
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
  description = `tool ${name}`,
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

async function waitForCatalog(
  deviceId: string,
  accept: (info: DeviceInfo | null) => boolean,
): Promise<DeviceInfo | null> {
  const deadline = Date.now() + 3000;
  let last: DeviceInfo | null = null;
  while (Date.now() < deadline) {
    const stub = env.DEVICE_CHANNEL.getByName(deviceId) as unknown as {
      describe(): Promise<DeviceInfo | null>;
    };
    last = await stub.describe();
    if (accept(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`catalog not updated: ${JSON.stringify(last)}`);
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

describe("codemode gateway MCP integration", () => {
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

  it("reflects hot-reloaded device tools on the next codemode request and emits a one-shot catalog notice", async () => {
    const user = await createUser("hot-reload");
    const device = await registerDevice(user.sessionToken, "reload-box", "linux");
    const row = await getDeviceRow(device.id);
    const userId = row.owner_id;
    const ws = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [
        makeTool("bash", "Run bash", { command: { type: "string" } }, ["command"]),
        makeTool("old_tool", "Old tool"),
      ],
    });
    await waitForOnline(env.DEVICE_CHANNEL.getByName(device.id), true);
    try {
      const before = await loadUserDevices(env, userId);
      const beforeCall = await mcpJsonRpc(before, "tools/call", {
        name: "codemode",
        arguments: {
          code: `return search({ query: "old_tool" }).items.map((item) => item.path);`,
        },
      });
      const beforeResult = beforeCall.result as {
        content: Array<{ type: string; text?: string }>;
      };
      expect(beforeResult.content).toHaveLength(1);
      const beforePaths = JSON.parse(
        beforeResult.content[0]!.text ?? "",
      ) as string[];
      expect(beforePaths).toContain('tools["reload-box"].old_tool');
      expect(beforePaths).not.toContain('tools["reload-box"].new_tool');

      ws.send(
        JSON.stringify({
          type: "tools",
          tools: [
            makeTool("bash", "Run bash", { command: { type: "string" } }, [
              "command",
            ]),
            makeTool("new_tool", "Fresh tool"),
            makeTool("renamed_tool", "Renamed tool"),
          ],
          revision: 1,
        }),
      );
      await waitForCatalog(
        device.id,
        (info) =>
          info?.tools.some((tool) => tool.name === "new_tool") === true &&
          info.tools.some((tool) => tool.name === "old_tool") === false,
      );

      const reloaded = await loadUserDevices(env, userId);
      const listed = await mcpJsonRpc(reloaded, "tools/list");
      const description = (
        listed.result as { tools: Array<{ name: string; description: string }> }
      ).tools[0]!.description;
      expect(description).toContain('tools["reload-box"].new_tool');
      expect(description).not.toContain('tools["reload-box"].old_tool');

      const callResp = await mcpJsonRpc(reloaded, "tools/call", {
        name: "codemode",
        arguments: {
          code: `
            const found = search({ query: "new_tool", namespace: "reload-box" });
            const { devices } = await tools.list_devices();
            return {
              paths: found.items.map((item) => item.path),
              devices,
            };
          `,
        },
      });
      const callResult = callResp.result as {
        content: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      expect(callResult.isError).toBeUndefined();
      expect(callResult.content).toHaveLength(2);
      const payload = JSON.parse(callResult.content[0]!.text ?? "") as {
        paths: string[];
        devices: Array<Record<string, unknown>>;
      };
      expect(payload.paths).toContain('tools["reload-box"].new_tool');
      expect(payload.devices[0]).toEqual({
        id: device.id,
        name: "reload-box",
        platform: "linux",
        online: true,
        namespace: "reload-box",
        toolCount: 3,
      });
      const notice = callResult.content[1]!.text ?? "";
      expect(notice).toContain(
        'Catalog updated: device "reload-box" tools changed.',
      );
      expect(notice).toContain("list_devices()");
      expect(notice).toContain("search(...)");
      expect(notice).toContain('search({ namespace: "reload-box" })');
      expect(notice).not.toContain("mcp_instructions({})");
      expect(notice.length).toBeLessThan(600);

      const afterNotice = await loadUserDevices(env, userId);
      const again = await mcpJsonRpc(afterNotice, "tools/call", {
        name: "codemode",
        arguments: { code: "return 1;" },
      });
      const againResult = again.result as {
        content: Array<{ type: string; text?: string }>;
      };
      expect(againResult.content).toHaveLength(1);

      ws.send(
        JSON.stringify({
          type: "tools",
          tools: [
            makeTool("bash", "Run bash", { command: { type: "string" } }, [
              "command",
            ]),
            makeTool("new_tool", "Fresh tool"),
            makeTool("mcp_instructions", "Local MCP guides"),
          ],
          revision: 2,
        }),
      );
      await waitForCatalog(
        device.id,
        (info) =>
          info?.tools.some((tool) => tool.name === "mcp_instructions") ===
          true,
      );
      const next = await loadUserDevices(env, userId);
      const instructionCall = await mcpJsonRpc(next, "tools/call", {
        name: "codemode",
        arguments: { code: "return 1;" },
      });
      const instructionResult = instructionCall.result as {
        content: Array<{ type: string; text?: string }>;
      };
      expect(instructionResult.content).toHaveLength(2);
      const instructionNotice = instructionResult.content[1]!.text ?? "";
      expect(instructionNotice).toContain(
        'tools["reload-box"].mcp_instructions({})',
      );
      expect(instructionNotice).toContain("list_devices()");
      expect(instructionNotice).toContain("search(...)");
    } finally {
      ws.close();
    }
  });

  it("does not leak catalog change notices across owners", async () => {
    const ownerA = await createUser("notice-owner-a");
    const ownerB = await createUser("notice-owner-b");
    const deviceA = await registerDevice(ownerA.sessionToken, "owner-a-box");
    const deviceB = await registerDevice(ownerB.sessionToken, "owner-b-box");
    const rowA = await getDeviceRow(deviceA.id);
    const rowB = await getDeviceRow(deviceB.id);
    const wsA = await connectDeviceChannel(deviceA.id, {
      id: deviceA.id,
      name: deviceA.name,
      platform: deviceA.platform,
      tools: [makeTool("ping")],
    });
    const wsB = await connectDeviceChannel(deviceB.id, {
      id: deviceB.id,
      name: deviceB.name,
      platform: deviceB.platform,
      tools: [makeTool("ping")],
    });
    await waitForOnline(env.DEVICE_CHANNEL.getByName(deviceA.id), true);
    await waitForOnline(env.DEVICE_CHANNEL.getByName(deviceB.id), true);
    try {
      wsA.send(
        JSON.stringify({
          type: "tools",
          tools: [makeTool("pong")],
          revision: 1,
        }),
      );
      await waitForCatalog(
        deviceA.id,
        (info) => info?.tools.some((tool) => tool.name === "pong") === true,
      );
      const devicesB = await loadUserDevices(env, rowB.owner_id);
      const callB = await mcpJsonRpc(devicesB, "tools/call", {
        name: "codemode",
        arguments: { code: "return 1;" },
      });
      const resultB = callB.result as {
        content: Array<{ type: string; text?: string }>;
      };
      expect(resultB.content).toHaveLength(1);

      const devicesA = await loadUserDevices(env, rowA.owner_id);
      const callA = await mcpJsonRpc(devicesA, "tools/call", {
        name: "codemode",
        arguments: { code: "return 1;" },
      });
      const resultA = callA.result as {
        content: Array<{ type: string; text?: string }>;
      };
      expect(resultA.content).toHaveLength(2);
      expect(resultA.content[1]!.text).toContain('"owner-a-box"');
    } finally {
      wsA.close();
      wsB.close();
    }
  });

  it("caps catalog notices at three devices and acknowledges only shown changes", async () => {
    const pending = new Set(["d-a", "d-b", "d-c", "d-d"]);
    const acknowledged: string[] = [];
    const makeChangedDev = (
      id: string,
      name: string,
      withInstructions = false,
    ): Device => ({
      id,
      name,
      platform: "linux",
      online: true,
      tools: [
        makeTool("ping", "Ping"),
        ...(withInstructions
          ? [makeTool("mcp_instructions", "Local MCP guides")]
          : []),
      ],
      get catalogChange() {
        if (!pending.has(id)) return undefined;
        return {
          revision: 1,
          acknowledge: async () => {
            pending.delete(id);
            acknowledged.push(id);
          },
        };
      },
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    const devices = makeUserDevices([
      makeChangedDev("d-d", "delta"),
      makeChangedDev("d-b", "bravo"),
      makeChangedDev("d-a", "alpha"),
      makeChangedDev("d-c", "charlie", true),
    ]);
    const first = await mcpJsonRpc(devices, "tools/call", {
      name: "codemode",
      arguments: { code: "return 1;" },
    });
    const firstResult = first.result as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(firstResult.content).toHaveLength(2);
    const firstNotice = firstResult.content[1]!.text ?? "";
    expect(firstNotice).toContain('device "alpha"');
    expect(firstNotice).toContain('device "bravo"');
    expect(firstNotice).toContain('device "charlie"');
    expect(firstNotice).not.toContain('device "delta"');
    expect(firstNotice).toContain("1 more device(s) changed");
    expect(firstNotice).toContain("tools.charlie.mcp_instructions({})");
    expect(firstNotice.length).toBeLessThan(1200);
    expect(acknowledged).toEqual(["d-a", "d-b", "d-c"]);

    const second = await mcpJsonRpc(devices, "tools/call", {
      name: "codemode",
      arguments: { code: "return 1;" },
    });
    const secondResult = second.result as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(secondResult.content).toHaveLength(2);
    const secondNotice = secondResult.content[1]!.text ?? "";
    expect(secondNotice).toContain('device "delta"');
    expect(secondNotice).not.toContain("more device(s) changed");
    expect(acknowledged).toEqual(["d-a", "d-b", "d-c", "d-d"]);

    const third = await mcpJsonRpc(devices, "tools/call", {
      name: "codemode",
      arguments: { code: "return 1;" },
    });
    const thirdResult = third.result as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(thirdResult.content).toHaveLength(1);
  });

  it("keeps full usable namespace examples in catalog notices", async () => {
    const longName =
      "this-is-a-very-long-device-name-that-would-have-been-truncated";
    const device: Device = {
      id: "dev-long-name",
      name: longName,
      platform: "linux",
      online: true,
      tools: [makeTool("mcp_instructions", "Local MCP guides")],
      catalogChange: {
        revision: 1,
        acknowledge: async () => {},
      },
      async call() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    };
    const response = await mcpJsonRpc(makeUserDevices([device]), "tools/call", {
      name: "codemode",
      arguments: { code: "return 1;" },
    });
    const result = response.result as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(result.content).toHaveLength(2);
    const notice = result.content[1]!.text ?? "";
    expect(notice).toContain(
      `search({ namespace: ${JSON.stringify(longName)} })`,
    );
    expect(notice).toContain(
      `tools[${JSON.stringify(longName)}].mcp_instructions({})`,
    );
    expect(notice).toContain(`${longName.slice(0, 45)}...`);
    expect(notice.length).toBeLessThan(900);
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
});
