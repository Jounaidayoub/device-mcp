import { describe, expect, it } from "vitest";
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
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

  it("replaces the old socket with 4009", async () => {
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
    const closed = waitForClose(first);
    const second = await connectDeviceChannel(device.id, hello);
    const event = await closed;
    expect(event.code).toBe(4009);
    await waitForOnline(stub, true);
    second.close();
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
    await runInDurableObject(
      stub,
      async (
        instance: {
          callTool: (input: {
            id: string;
            name: string;
            arguments: Record<string, unknown>;
          }) => Promise<unknown>;
          testPending?: Promise<unknown>;
        },
      ) => {
        const pending = instance.callTool({
          id: crypto.randomUUID(),
          name: "read",
          arguments: { path: "note.txt" },
        });
        instance.testPending = pending.then(
          () => "resolved",
          (error: Error) => error.message,
        );
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const response = await SELF.fetch(`${BASE}/devices/${device.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    expect(response.status).toBe(204);
    const message = await runInDurableObject(
      stub,
      async (instance: { testPending?: Promise<unknown> }) =>
        String(await instance.testPending),
    );
    expect(message).toMatch(/Device offline/);
    const event = await closed;
    expect(event.code).toBe(4001);
  });
});
