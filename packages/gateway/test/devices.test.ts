import { describe, expect, it } from "vitest";
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { DEVICE_REPLACED_CLOSE_CODE } from "@device-mcp/core";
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

async function readNoticeToken(
  stub: DurableObjectStub<DeviceChannel>,
): Promise<string | null> {
  const state = await (
    stub as unknown as {
      snapshot(): Promise<{ info: unknown; notice: string | null } | null>;
    }
  ).snapshot();
  return state?.notice ?? null;
}

async function waitForNotice(
  stub: DurableObjectStub<DeviceChannel>,
  want: boolean,
): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (((await readNoticeToken(stub).catch(() => null)) !== null) === want) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`pending notice state ${want} timed out`);
}

describe("device registration and lookup", () => {
  it("rejects malformed registration bodies without creating a device", async () => {
    const user = await createUser("invalid-register");
    for (const body of ["not-json", JSON.stringify(null), JSON.stringify({ name: 1, platform: "linux" })]) {
      const response = await SELF.fetch(`${BASE}/api/devices/register`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${user.sessionToken}`,
          "Content-Type": "application/json",
        },
        body,
      });
      expect(response.status).toBe(400);
    }
    expect(await listDevices(user.sessionToken)).toEqual([]);
  });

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
    const response = await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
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
    const response = await SELF.fetch(`${BASE}/api/device/self`, {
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
    await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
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
    await SELF.fetch(`${BASE}/api/devices/${first.id}`, {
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
    const response = await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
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

  it("ignores malformed persisted device metadata", async () => {
    const user = await createUser("malformed-storage");
    const device = await registerDevice(user.sessionToken);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    await runInDurableObject(stub, async (instance) => {
      const ctx = (instance as unknown as {
        ctx: { storage: { put(key: string, value: unknown): Promise<void> } };
      }).ctx;
      await ctx.storage.put("deviceInfo", { id: device.id, tools: "invalid" });
    });
    expect(await runInDurableObject(stub, (instance) => instance.describe())).toBeNull();
    expect(await runInDurableObject(stub, (instance) => instance.snapshot())).toBeNull();
    client.close();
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
        connectionId: "00000000-0000-4000-8000-000000000002",
        acceptedAt: now - 100,
      }),
    };
    const stale = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => ({
        deviceId: "d1",
        connectionId: "00000000-0000-4000-8000-000000000001",
        acceptedAt: now - 80_000,
      }),
    };
    expect(selectActiveSocket([closing, stale], () => null, now)).toBeUndefined();

    const fresh = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => ({
        deviceId: "d1",
        connectionId: "00000000-0000-4000-8000-000000000003",
        acceptedAt: now - 1_000,
      }),
    };
    expect(
      selectActiveSocket([stale, fresh, closing], () => null, now),
    ).toBe(fresh);
    expect(selectActiveSocket([{
      ...fresh,
      deserializeAttachment: () => ({ ...fresh.deserializeAttachment(), acceptedAt: "invalid" }),
    }], () => null, now)).toBeUndefined();
    const { acceptedAt, ...legacyAttachment } = fresh.deserializeAttachment();
    const legacy = { ...fresh, deserializeAttachment: () => legacyAttachment };
    expect(selectActiveSocket([legacy], () => new Date(acceptedAt), now)).toBe(legacy);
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
    const response = await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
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
  it("records hostChanged snapshots for the active socket and clears the pending notice", async () => {
    const user = await createUser("host-changed");
    const device = await registerDevice(user.sessionToken);
    const initial = {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    };
    const client = await connectDeviceChannel(device.id, initial);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    const updated = {
      id: device.id,
      name: `${device.name}-renamed`,
      platform: "darwin",
      tools: [
        {
          name: "fresh_tool",
          description: "Fresh tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    };
    client.send(JSON.stringify({ type: "hostChanged", info: updated }));
    await waitForNotice(stub, true);
    const state = await runInDurableObject(stub, async (instance) =>
      instance.snapshot(),
    );
    expect(state?.info).toEqual(updated);
    expect(typeof state?.notice).toBe("string");
    const described = await runInDurableObject(stub, async (instance) =>
      instance.describe(),
    );
    expect(described).toEqual(updated);
    await runInDurableObject(stub, async (instance) => {
      await instance.clearNotice(state!.notice!);
    });
    expect(await readNoticeToken(stub)).toBeNull();
    client.close();
  });

  it("closes hostChanged before hello with 1008", async () => {
    const user = await createUser("host-changed-early");
    const device = await registerDevice(user.sessionToken);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    const response = await stub.fetch(
      new Request(`${BASE}/api/device/ws`, {
        headers: { Upgrade: "websocket" },
      }),
    );
    expect(response.status).toBe(101);
    const client = response.webSocket!;
    (client as unknown as { accept(): void }).accept();
    const closed = waitForClose(client);
    client.send(
      JSON.stringify({
        type: "hostChanged",
        info: {
          id: device.id,
          name: device.name,
          platform: device.platform,
          tools: [],
        },
      }),
    );
    const event = await closed;
    expect(event.code).toBe(1008);
    expect(event.reason).toContain("unexpected hostChanged before hello");
  });

  it("rejects hostChanged from a non-active socket", async () => {
    const user = await createUser("host-changed-inactive");
    const device = await registerDevice(user.sessionToken);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    const initial = {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    };
    const updated = {
      id: device.id,
      name: `${device.name}-renamed`,
      platform: "darwin",
      tools: [],
    };
    const client = await connectDeviceChannel(device.id, initial);
    await waitForOnline(stub, true);
    try {
      const outcome = await runInDurableObject(stub, async (instance) => {
        let closed: { code?: number; reason?: string } = {};
        const inactive = {
          readyState: WebSocket.OPEN,
          deserializeAttachment: () => ({
            deviceId: device.id,
            connectionId: "00000000-0000-4000-8000-000000000004",
            acceptedAt: Date.now() - 1_000,
          }),
          close(code?: number, reason?: string) {
            closed = { code, reason };
          },
        };
        await instance.webSocketMessage(
          inactive as unknown as WebSocket,
          JSON.stringify({ type: "hostChanged", info: updated }),
        );
        const state = await instance.snapshot();
        return {
          closed,
          described: state?.info ?? null,
          notice: state?.notice ?? null,
        };
      });
      expect(outcome.closed).toEqual({
        code: DEVICE_REPLACED_CLOSE_CODE,
        reason: "replaced",
      });
      expect(outcome.described).toEqual(initial);
      expect(outcome.notice).toBeNull();
    } finally {
      client.close();
    }
  });

  it("clears pending notices on hello and reconnect", async () => {
    const user = await createUser("host-changed-hello");
    const device = await registerDevice(user.sessionToken);
    const initial = {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    };
    const updated = {
      id: device.id,
      name: `${device.name}-renamed`,
      platform: device.platform,
      tools: [
        {
          name: "fresh_tool",
          description: "Fresh tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    };
    const client = await connectDeviceChannel(device.id, initial);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    await waitForOnline(stub, true);
    client.send(JSON.stringify({ type: "hostChanged", info: updated }));
    await waitForNotice(stub, true);
    client.send(JSON.stringify({ type: "hello", info: initial }));
    await waitForNotice(stub, false);
    expect(
      await runInDurableObject(stub, async (instance) => instance.describe()),
    ).toEqual(initial);
    client.send(JSON.stringify({ type: "hostChanged", info: updated }));
    await waitForNotice(stub, true);
    const reopened = await connectDeviceChannel(device.id, updated);
    await waitForOnline(stub, true);
    expect(await readNoticeToken(stub)).toBeNull();
    expect(
      await runInDurableObject(stub, async (instance) => instance.describe()),
    ).toEqual(updated);
    reopened.close();
  });

  it("clears only the shown notice token and preserves a newer change", async () => {
    const user = await createUser("host-changed-token");
    const device = await registerDevice(user.sessionToken);
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    const initial = {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    };
    const client = await connectDeviceChannel(device.id, initial);
    await waitForOnline(stub, true);
    try {
      const firstInfo = {
        ...initial,
        tools: [
          {
            name: "first_tool",
            description: "First",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      const secondInfo = {
        ...initial,
        tools: [
          {
            name: "second_tool",
            description: "Second",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      client.send(JSON.stringify({ type: "hostChanged", info: firstInfo }));
      await waitForNotice(stub, true);
      const first = await runInDurableObject(stub, async (instance) =>
        instance.snapshot(),
      );
      const firstToken = first!.notice!;
      client.send(JSON.stringify({ type: "hostChanged", info: secondInfo }));
      let secondToken: string | null = null;
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const state = await runInDurableObject(stub, async (instance) =>
          instance.snapshot(),
        );
        if (state?.notice && state.notice !== firstToken) {
          secondToken = state.notice;
          expect(state.info).toEqual(secondInfo);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(secondToken).not.toBeNull();
      await runInDurableObject(stub, async (instance) => {
        await instance.clearNotice(firstToken);
      });
      expect(await readNoticeToken(stub)).toBe(secondToken);
      await runInDurableObject(stub, async (instance) => {
        await instance.clearNotice(secondToken!);
      });
      expect(await readNoticeToken(stub)).toBeNull();
    } finally {
      client.close();
    }
  });

  it("closes invalid payloads with a UTF-8-safe 1008 reason", async () => {
    const user = await createUser("invalid-close-reason");
    const device = await registerDevice(user.sessionToken);
    const client = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [],
    });
    try {
      const closed = waitForClose(client);
      client.send(
        JSON.stringify({
          type: "call",
          call: {
            id: "x".repeat(200),
            name: "ping",
            arguments: {},
          },
        }),
      );
      const event = await closed;
      expect(event.code).toBe(1008);
      expect(Buffer.byteLength(event.reason, "utf8")).toBeLessThanOrEqual(123);
      expect(event.reason.length).toBeGreaterThan(0);
    } finally {
      client.close();
    }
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

describe("device MCP visibility settings API", () => {
  it("reports mcpSummary on list, live metadata and disconnected overrides on detail, and enforces auth/validation", async () => {
    const owner = await createUser("mcp-owner");
    const other = await createUser("mcp-other");
    const device = await registerDevice(owner.sessionToken, "mcp-box", "linux");
    const legacy = await registerDevice(
      owner.sessionToken,
      "legacy-box",
      "linux",
    );
    const revoked = await registerDevice(
      owner.sessionToken,
      "revoked-box",
      "linux",
    );
    await SELF.fetch(`${BASE}/api/devices/${revoked.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });

    expect((await SELF.fetch(`${BASE}/api/devices/${device.id}`)).status).toBe(
      401,
    );
    expect(
      (
        await SELF.fetch(`${BASE}/api/devices/${device.id}/mcp-servers`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "alpha", enabled: false }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
          headers: { Authorization: `Bearer ${other.sessionToken}` },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${BASE}/api/devices/${device.id}/mcp-servers`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${other.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "alpha", enabled: false }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${BASE}/api/devices/${revoked.id}`, {
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${BASE}/api/devices/${revoked.id}/mcp-servers`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "alpha", enabled: false }),
        })
      ).status,
    ).toBe(404);

    for (const invalidBody of [
      { name: "", enabled: false },
      { name: "bad\nname", enabled: false },
      { name: "alpha", enabled: "no" },
      null,
    ]) {
      const response = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(invalidBody),
        },
      );
      expect(response.status).toBe(400);
    }

    const offlineList = (await listDevices(owner.sessionToken)) as Array<{
      id: string;
      online: boolean;
      mcpSummary: { total: number; enabled: number } | null;
    }>;
    expect(
      offlineList.find((entry) => entry.id === device.id)?.mcpSummary,
    ).toBeNull();

    const wsLegacy = await connectDeviceChannel(legacy.id, {
      id: legacy.id,
      name: legacy.name,
      platform: legacy.platform,
      tools: [],
    });
    const scopedName = "@scope/github.mcp";
    const ws = await connectDeviceChannel(device.id, {
      id: device.id,
      name: device.name,
      platform: device.platform,
      tools: [
        {
          name: "alpha_ping",
          description: "Ping alpha server",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: `${scopedName}_issues`,
          description: "List issues",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      mcpServers: [
        {
          name: scopedName,
          title: "GitHub",
          description: "Repository access",
          hasInstructions: true,
          instructionsSummary: "Use issues tool.",
          tools: [`${scopedName}_issues`],
        },
        {
          name: "alpha",
          hasInstructions: false,
          tools: ["alpha_ping"],
        },
      ],
    });
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    const legacyStub = env.DEVICE_CHANNEL.getByName(legacy.id);
    try {
      await waitForOnline(stub, true);
      await waitForOnline(legacyStub, true);

      const initialList = (await listDevices(owner.sessionToken)) as Array<{
        id: string;
        mcpSummary: { total: number; enabled: number } | null;
      }>;
      expect(
        initialList.find((entry) => entry.id === device.id)?.mcpSummary,
      ).toEqual({ total: 2, enabled: 2 });
      expect(
        initialList.find((entry) => entry.id === legacy.id)?.mcpSummary,
      ).toBeNull();

      const legacyDetailResp = await SELF.fetch(
        `${BASE}/api/devices/${legacy.id}`,
        { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
      );
      expect(legacyDetailResp.status).toBe(200);
      expect(await legacyDetailResp.json()).toMatchObject({
        id: legacy.id,
        online: true,
        mcpCatalogSupported: false,
        mcpServers: [],
      });

      const disableScoped = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: scopedName, enabled: false }),
        },
      );
      expect(disableScoped.status).toBe(200);
      expect(await disableScoped.json()).toEqual({
        name: scopedName,
        enabled: false,
      });
      await waitForNotice(stub, true);

      const disableGhost = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "removed-server", enabled: false }),
        },
      );
      expect(disableGhost.status).toBe(200);

      const updatedList = (await listDevices(owner.sessionToken)) as Array<{
        id: string;
        mcpSummary: { total: number; enabled: number } | null;
      }>;
      expect(
        updatedList.find((entry) => entry.id === device.id)?.mcpSummary,
      ).toEqual({ total: 2, enabled: 1 });

      const detailResp = await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
        headers: { Authorization: `Bearer ${owner.sessionToken}` },
      });
      expect(detailResp.status).toBe(200);
      expect(detailResp.headers.get("Cache-Control")).toBe("no-store");
      const detail = (await detailResp.json()) as {
        online: boolean;
        mcpCatalogSupported: boolean | null;
        mcpServers: unknown[];
      };
      expect(detail.online).toBe(true);
      expect(detail.mcpCatalogSupported).toBe(true);
      expect(detail.mcpServers).toEqual([
        {
          name: scopedName,
          title: "GitHub",
          description: "Repository access",
          hasInstructions: true,
          instructionsSummary: "Use issues tool.",
          connected: true,
          enabled: false,
          tools: [
            { name: `${scopedName}_issues`, description: "List issues" },
          ],
        },
        {
          name: "alpha",
          hasInstructions: false,
          connected: true,
          enabled: true,
          tools: [{ name: "alpha_ping", description: "Ping alpha server" }],
        },
        {
          name: "removed-server",
          hasInstructions: false,
          connected: false,
          enabled: false,
          tools: [],
        },
      ]);

      const enableGhost = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/mcp-servers`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "removed-server", enabled: true }),
        },
      );
      expect(enableGhost.status).toBe(200);

      ws.close();
      await waitForOnline(stub, false);

      const offlineDetailResp = await SELF.fetch(
        `${BASE}/api/devices/${device.id}`,
        { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
      );
      expect(offlineDetailResp.status).toBe(200);
      expect(await offlineDetailResp.json()).toMatchObject({
        online: false,
        mcpCatalogSupported: null,
        mcpServers: [
          {
            name: scopedName,
            hasInstructions: false,
            connected: false,
            enabled: false,
            tools: [],
          },
        ],
        skillCatalogSupported: null,
        skills: [],
      });
    } finally {
      ws.close();
      wsLegacy.close();
    }
  });
});

describe("per-device skill visibility settings", () => {
  it("exposes skillSummary, device detail skills, auth isolation, and offline overrides", async () => {
    const owner = await createUser("skills-owner");
    const other = await createUser("skills-other");
    const device = await registerDevice(owner.sessionToken, "skill-box", "linux");
    const stub = env.DEVICE_CHANNEL.getByName(device.id);
    const digest = `sha256:${"c".repeat(64)}`;
    const ws = await connectDeviceChannel(device.id, {
      id: device.id,
      name: "skill-box",
      platform: "linux",
      tools: [],
      skills: [
        {
          name: "alpha-skill",
          description: "Alpha workflow.",
          frontmatter: { name: "alpha-skill", description: "Alpha workflow." },
          baseDir: "/skills/alpha-skill",
          files: [
            { path: "SKILL.md", size: 42, digest },
            { path: "references/notes.md", size: 19, digest },
          ],
        },
        {
          name: "beta-skill",
          description: "Beta workflow.",
          frontmatter: { name: "beta-skill", description: "Beta workflow." },
          baseDir: "/skills/beta-skill",
          files: [{ path: "SKILL.md", size: 25, digest }],
        },
      ],
    });
    try {
      await waitForOnline(stub, true);
      const unauthPatch = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/skills`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "alpha-skill", enabled: false }),
        },
      );
      expect(unauthPatch.status).toBe(401);

      const otherPatch = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/skills`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${other.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "alpha-skill", enabled: false }),
        },
      );
      expect(otherPatch.status).toBe(404);

      const disableResp = await SELF.fetch(
        `${BASE}/api/devices/${device.id}/skills`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "alpha-skill", enabled: false }),
        },
      );
      expect(disableResp.status).toBe(200);
      expect(disableResp.headers.get("Cache-Control")).toBe("no-store");
      expect(await disableResp.json()).toEqual({
        name: "alpha-skill",
        enabled: false,
      });

      const list = (await listDevices(owner.sessionToken)) as Array<{
        id: string;
        skillSummary: { total: number; enabled: number } | null;
      }>;
      expect(list.find((entry) => entry.id === device.id)?.skillSummary).toEqual({
        total: 2,
        enabled: 1,
      });

      const detailResp = await SELF.fetch(`${BASE}/api/devices/${device.id}`, {
        headers: { Authorization: `Bearer ${owner.sessionToken}` },
      });
      expect(detailResp.status).toBe(200);
      const detail = (await detailResp.json()) as {
        skillCatalogSupported: boolean | null;
        skills: unknown[];
      };
      expect(detail.skillCatalogSupported).toBe(true);
      expect(detail.skills).toEqual([
        {
          name: "alpha-skill",
          description: "Alpha workflow.",
          connected: true,
          enabled: false,
          files: [
            { path: "SKILL.md", size: 42 },
            { path: "references/notes.md", size: 19 },
          ],
        },
        {
          name: "beta-skill",
          description: "Beta workflow.",
          connected: true,
          enabled: true,
          files: [{ path: "SKILL.md", size: 25 }],
        },
      ]);

      ws.close();
      await waitForOnline(stub, false);

      const offlineDetailResp = await SELF.fetch(
        `${BASE}/api/devices/${device.id}`,
        { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
      );
      expect(offlineDetailResp.status).toBe(200);
      expect(await offlineDetailResp.json()).toMatchObject({
        online: false,
        skillCatalogSupported: null,
        skills: [
          {
            name: "alpha-skill",
            description: "",
            connected: false,
            enabled: false,
            files: [],
          },
        ],
      });
    } finally {
      ws.close();
    }
  });
});
