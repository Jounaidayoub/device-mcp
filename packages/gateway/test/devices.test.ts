import { describe, expect, it } from "vitest";
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { DEVICE_REPLACED_CLOSE_CODE } from "@device-mcp/core";
import type { DeviceInfo, ToolDefinition } from "@device-mcp/core";
import {
  selectActiveSocket,
  type DeviceChannel,
} from "../src/deviceChannel.js";
import {
  DeviceUnavailableError,
  resolveDevice,
  type Device,
} from "../src/mcp/devices.js";
import {
  connectDeviceChannel,
  createUser,
  fetchDeviceWs,
  getDeviceRow,
  hashDeviceToken,
  listDevices,
  registerDevice,
  waitForClose,
  waitForOnline,
} from "./helpers.js";

const BASE = "http://localhost:8787";

function makeTool(name: string, description = `tool ${name}`): ToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: "object", properties: {} },
  };
}

async function waitForInfo(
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
  throw new Error(`device info not updated: ${JSON.stringify(last)}`);
}

describe("device registration and lookup", () => {
  it("stores token hash and active row", async () => {
    const user = await createUser("register");
    const device = await registerDevice(user.sessionToken);
    const row = await getDeviceRow(device.id);
    expect(row.active).toBe(1);
    expect(row.revoked_at).toBeNull();
    expect(row.token_hash).toBe(await hashDeviceToken(device.token));
    expect(row.owner_id.length).toBeGreaterThan(0);
    expect(row.token_hash).not.toContain(device.token);
  });
});

describe("revocation", () => {
  it("owner revoke soft-deletes the row", async () => {
    const user = await createUser("owner-revoke");
    const device = await registerDevice(user.sessionToken);
    const response = await SELF.fetch(`${BASE}/devices/${device.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    expect(response.status).toBe(204);
    const row = await getDeviceRow(device.id);
    expect(row.active).toBe(0);
    expect(row.revoked_at).not.toBeNull();
  });

  it("self revoke soft-deletes the row", async () => {
    const user = await createUser("self-revoke");
    const device = await registerDevice(user.sessionToken);
    const response = await SELF.fetch(`${BASE}/device/self`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${device.token}` },
    });
    expect(response.status).toBe(204);
    const row = await getDeviceRow(device.id);
    expect(row.active).toBe(0);
    expect(row.revoked_at).not.toBeNull();
  });

  it("revoked token gets 401 on the device channel", async () => {
    const user = await createUser("revoked-401");
    const device = await registerDevice(user.sessionToken);
    await SELF.fetch(`${BASE}/devices/${device.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    const response = await fetchDeviceWs(device.token);
    expect(response?.status).toBe(401);
  });

  it("lists active devices only", async () => {
    const user = await createUser("list-active");
    const first = await registerDevice(user.sessionToken, "first");
    const second = await registerDevice(user.sessionToken, "second");
    await SELF.fetch(`${BASE}/devices/${first.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    const listed = (await listDevices(user.sessionToken)) as Array<{
      id: string;
      online: boolean;
    }>;
    const ids = listed.map((device) => device.id);
    expect(ids).toContain(second.id);
    expect(ids).not.toContain(first.id);
  });

  it("enforces owner isolation with 404", async () => {
    const owner = await createUser("owner");
    const other = await createUser("other");
    const device = await registerDevice(owner.sessionToken);
    const response = await SELF.fetch(`${BASE}/devices/${device.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${other.sessionToken}` },
    });
    expect(response.status).toBe(404);
    const row = await getDeviceRow(device.id);
    expect(row.active).toBe(1);
    const listed = (await listDevices(other.sessionToken)) as Array<{
      id: string;
    }>;
    expect(listed.map((entry) => entry.id)).not.toContain(device.id);
  });
});

describe("device channel", () => {
  it("reports online true and false through describe", async () => {
    const user = await createUser("online");
    const device = await registerDevice(user.sessionToken);
    const before = (await listDevices(user.sessionToken)) as Array<{
      id: string;
      online: boolean;
    }>;
    expect(
      before.find((entry) => entry.id === device.id)?.online,
    ).toBe(false);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const during = (await listDevices(user.sessionToken)) as Array<{
      id: string;
      online: boolean;
    }>;
    expect(
      during.find((entry) => entry.id === device.id)?.online,
    ).toBe(true);
    client.close();
    await waitForOnline(stub, false);
    const after = (await listDevices(user.sessionToken)) as Array<{
      id: string;
      online: boolean;
    }>;
    expect(
      after.find((entry) => entry.id === device.id)?.online,
    ).toBe(false);
  });

  it("replaces the old socket with 4000 and fails pending calls", async () => {
    const user = await createUser("replace");
    const device = await registerDevice(user.sessionToken);
    const hello = {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    };
    const first = await connectDeviceChannel(device.id, hello);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      const pending = instance.callTool({
        id: crypto.randomUUID(),
        name: "read",
        arguments: { path: "note.txt" },
      });
      (instance as unknown as { testPending: Promise<unknown> }).testPending =
        pending.then(
          () => "resolved",
          (error: Error) => error.message,
        );
    });
    const closed = waitForClose(first);
    const second = await connectDeviceChannel(device.id, hello);
    const event = await closed;
    expect(event.code).toBe(DEVICE_REPLACED_CLOSE_CODE);
    const message = await runInDurableObject(
      stub,
      async (instance: DeviceChannel) =>
        String(
          await (instance as unknown as { testPending?: Promise<unknown> })
            .testPending,
        ),
    );
    expect(message).toMatch(/Device offline/);
    await waitForOnline(stub, true);
    second.close();
  });

  it("cancelCall sends cancel and settles pending call locally", async () => {
    const user = await createUser("cancel");
    const device = await registerDevice(user.sessionToken);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const received: string[] = [];
    client.addEventListener("message", (event) => {
      received.push(String(event.data));
    });
    const callId = crypto.randomUUID();
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      const pending = instance.callTool({
        id: callId,
        name: "bash",
        arguments: { command: "sleep 60" },
      });
      (instance as unknown as { testPending: Promise<unknown> }).testPending =
        pending.then(
          () => "resolved",
          (error: Error) => error.message,
        );
      await instance.cancelCall(callId);
    });
    const message = await runInDurableObject(
      stub,
      async (instance: DeviceChannel) =>
        String(
          await (instance as unknown as { testPending?: Promise<unknown> })
            .testPending,
        ),
    );
    expect(message).toMatch(/cancelled/i);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      received.some((raw) => {
        const parsed = JSON.parse(raw) as { type?: string; id?: string };
        return parsed.type === "cancel" && parsed.id === callId;
      }),
    ).toBe(true);
    client.close();
  });

  it("callTool timeout rejects hung calls", async () => {
    const user = await createUser("timeout");
    const device = await registerDevice(user.sessionToken);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const message = await runInDurableObject(
      stub,
      async (instance: DeviceChannel) => {
        try {
          await instance.callTool(
            {
              id: crypto.randomUUID(),
              name: "bash",
              arguments: { command: "sleep 60" },
            },
            50,
          );
          return "resolved";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    );
    expect(message).toMatch(/timed out/);
    client.close();
  });

  it("excludes CLOSING and stale sockets when selecting the active socket", () => {
    const now = 100_000;
    const closing = {
      readyState: WebSocket.CLOSING,
      deserializeAttachment: () => ({
        deviceId: "d1",
        connectionId: "c2",
        acceptedAt: now - 100,
      }),
    };
    const stale = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => ({
        deviceId: "d1",
        connectionId: "c1",
        acceptedAt: now - 80_000,
      }),
    };
    expect(selectActiveSocket([closing, stale], () => null, now)).toBeUndefined();

    const fresh = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => ({
        deviceId: "d1",
        connectionId: "c3",
        acceptedAt: now - 1_000,
      }),
    };
    expect(
      selectActiveSocket([stale, fresh, closing], () => null, now),
    ).toBe(fresh);
  });

  it("accepts tools snapshots from the active socket, ignores stale revisions, and leaves pending calls intact", async () => {
    const user = await createUser("tools-update");
    const device = await registerDevice(user.sessionToken, "tools-host", "linux");
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [makeTool("ping")],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const receivedCalls: Array<{ id: string; name: string }> = [];
    client.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        type?: string;
        call?: { id: string; name: string };
      };
      if (message.type === "call" && message.call) {
        receivedCalls.push(message.call);
      }
    });
    const callId = crypto.randomUUID();
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      const pending = instance.callTool({
        id: callId,
        name: "ping",
        arguments: {},
      });
      (instance as unknown as { testPending: Promise<unknown> }).testPending =
        pending.then(
          (result) => result.content[0]?.type === "text" ? result.content[0].text : "",
          (error: Error) => error.message,
        );
    });
    const deadline = Date.now() + 2000;
    while (receivedCalls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(receivedCalls[0]?.id).toBe(callId);

    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("pong", "new tool")],
        revision: 1,
      }),
    );
    const updated = await waitForInfo(
      device.id,
      (info) => info?.tools.some((tool) => tool.name === "pong") === true,
    );
    expect(updated).toEqual({
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [makeTool("pong", "new tool")],
    });

    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("stale")],
        revision: 1,
      }),
    );
    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("older")],
        revision: 0,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    const afterStale = await waitForInfo(device.id, () => true);
    expect(afterStale?.tools.map((tool) => tool.name)).toEqual(["pong"]);

    client.send(
      JSON.stringify({ type: "result", id: callId, result: { content: [{ type: "text", text: "still-done" }] } }),
    );
    const pendingResult = await runInDurableObject(
      stub,
      async (instance: DeviceChannel) =>
        String(
          await (instance as unknown as { testPending?: Promise<unknown> })
            .testPending,
        ),
    );
    expect(pendingResult).toBe("still-done");

    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("next"), makeTool("pong")],
        revision: 2,
      }),
    );
    const next = await waitForInfo(
      device.id,
      (info) =>
        info?.tools.some((tool) => tool.name === "next") === true,
    );
    expect(next?.tools.map((tool) => tool.name)).toEqual(["next", "pong"]);
    client.close();
  });

  it("rejects tools updates from non-active sockets and before hello", async () => {
    const user = await createUser("tools-identity");
    const active = await registerDevice(user.sessionToken, "active-host");
    const client = await connectDeviceChannel(active.id, {
      id: active.id,
      name: active.name,
      platform: active.platform,
      tools: [makeTool("ping")],
    });
    const stub = env.DEVICE_CHANNEL.getByName(active.id);
    await waitForOnline(stub, true);
    const fakeCloses: Array<{ code: number; reason: string }> = [];
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      const fake = {
        deserializeAttachment: () => ({
          deviceId: active.id,
          connectionId: "fake",
          acceptedAt: 0,
        }),
        close: (code: number, reason?: string) => {
          fakeCloses.push({ code, reason: reason ?? "" });
        },
      };
      await instance.webSocketMessage(
        fake as unknown as WebSocket,
        JSON.stringify({
          type: "tools",
          tools: [makeTool("forged")],
          revision: 1,
        }),
      );
    });
    expect(fakeCloses[0]?.code).toBe(DEVICE_REPLACED_CLOSE_CODE);
    const info = await (
      stub as unknown as { describe(): Promise<DeviceInfo | null> }
    ).describe();
    expect(info?.tools.map((tool) => tool.name)).toEqual(["ping"]);
    client.close();

    const fresh = await registerDevice(user.sessionToken, "no-hello");
    const freshStub = env.DEVICE_CHANNEL.getByName(fresh.id);
    const response = await freshStub.fetch(
      new Request(`${BASE}/device/ws`, {
        headers: { Upgrade: "websocket" },
      }),
    );
    const raw = response.webSocket;
    expect(raw).not.toBeNull();
    (raw as unknown as { accept(): void }).accept();
    const closed = waitForClose(raw as WebSocket);
    (raw as WebSocket).send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("early")],
        revision: 1,
      }),
    );
    const event = await closed;
    expect(event.code).toBe(1008);
    expect(
      await (
        freshStub as unknown as {
          describe(): Promise<DeviceInfo | null>;
        }
      ).describe(),
    ).toBeNull();
  });

  it("returns consistent catalog info and change revisions and ignores stale acks", async () => {
    const user = await createUser("catalog-pair");
    const device = await registerDevice(user.sessionToken, "catalog-host");
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [makeTool("ping")],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("pong")],
        revision: 1,
      }),
    );
    await waitForInfo(
      device.id,
      (info) => info?.tools.some((tool) => tool.name === "pong") === true,
    );
    const first = await runInDurableObject(
      stub,
      (instance: DeviceChannel) => instance.describeWithCatalogChange(),
    );
    expect(first?.info.tools.map((tool) => tool.name)).toEqual(["pong"]);
    expect(first?.change).toEqual({ revision: 1 });

    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("fresh")],
        revision: 2,
      }),
    );
    await waitForInfo(
      device.id,
      (info) => info?.tools.some((tool) => tool.name === "fresh") === true,
    );
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      await instance.acknowledgeCatalogChange(1);
    });
    const second = await runInDurableObject(
      stub,
      (instance: DeviceChannel) => instance.describeWithCatalogChange(),
    );
    expect(second?.info.tools.map((tool) => tool.name)).toEqual(["fresh"]);
    expect(second?.change).toEqual({ revision: 2 });
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      await instance.acknowledgeCatalogChange(2);
    });
    const third = await runInDurableObject(
      stub,
      (instance: DeviceChannel) => instance.describeWithCatalogChange(),
    );
    expect(third?.change).toBeNull();
    client.close();
  });

  it("closes the active socket on malformed tools snapshots", async () => {
    const user = await createUser("tools-invalid");
    const device = await registerDevice(user.sessionToken, "invalid-tools");
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [makeTool("ping")],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const closed = waitForClose(client);
    client.send(
      JSON.stringify({
        type: "tools",
        tools: [makeTool("bad")],
        revision: -1,
      }),
    );
    const event = await closed;
    expect(event.code).toBe(1008);
  });

  it("fails pending calls with 4001 on revoke", async () => {
    const user = await createUser("pending");
    const device = await registerDevice(user.sessionToken);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const closed = waitForClose(client);
    await runInDurableObject(stub, async (instance: DeviceChannel) => {
      const pending = instance.callTool({
        id: crypto.randomUUID(),
        name: "read",
        arguments: { path: "note.txt" },
      });
      (instance as unknown as { testPending: Promise<unknown> }).testPending =
        pending.then(
          () => "resolved",
          (error: Error) => error.message,
        );
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const response = await SELF.fetch(`${BASE}/devices/${device.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    expect(response.status).toBe(204);
    const message = await runInDurableObject(
      stub,
      async (instance: DeviceChannel) =>
        String(
          await (instance as unknown as { testPending?: Promise<unknown> })
            .testPending,
        ),
    );
    expect(message).toMatch(/Device offline/);
    const event = await closed;
    expect(event.code).toBe(4001);
  });
});

describe("resolveDevice", () => {
  function makeDevice(id: string, name: string, online: boolean): Device {
    return {
      id,
      name,
      platform: "linux",
      online,
      tools: [],
      async call() {
        return { content: [] };
      },
    };
  }

  it("prefers the unique online device when display names collide", () => {
    const offline = makeDevice("d1", "laptop", false);
    const online = makeDevice("d2", "laptop", true);
    expect(resolveDevice([offline, online], "laptop")).toBe(online);
  });

  it("errors as ambiguous when multiple matching devices are online or all are offline", () => {
    const onlineA = makeDevice("d1", "laptop", true);
    const onlineB = makeDevice("d2", "laptop", true);
    expect(() => resolveDevice([onlineA, onlineB], "laptop")).toThrow(
      DeviceUnavailableError,
    );

    const offlineA = makeDevice("d3", "laptop", false);
    const offlineB = makeDevice("d4", "laptop", false);
    expect(() => resolveDevice([offlineA, offlineB], "laptop")).toThrow(
      DeviceUnavailableError,
    );
  });
});
