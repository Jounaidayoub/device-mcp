import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createDb } from "../src/db.js";
import { activity } from "../src/db/schema.js";
import { activityHistoryEnabled } from "../src/activity/config.js";
import { persistActivity } from "../src/activity/history.js";
import { createUser } from "./helpers.js";

const BASE = "http://localhost:8787";

const activityResponse = z.object({
  enabled: z.boolean(),
  events: z.array(z.record(z.string(), z.unknown())),
  nextCursor: z.string().nullable(),
});

async function userIdByEmail(email: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM user WHERE email = ?")
    .bind(email)
    .first();
  return z.object({ id: z.string() }).parse(row).id;
}

function authHeader(sessionToken: string): HeadersInit {
  return { Authorization: `Bearer ${sessionToken}` };
}

async function getActivity(
  sessionToken: string,
  query = "",
) {
  const response = await SELF.fetch(`${BASE}/api/activity${query}`, {
    headers: authHeader(sessionToken),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

async function insertActivityRow(
  ownerId: string,
  at: number,
  id: string,
  type: string,
  extra: Record<string, unknown> = {},
) {
  await createDb(env).insert(activity).values({
    id,
    at: new Date(at),
    type,
    ownerId,
    data: { at, type, ...extra },
  });
}

describe("activity persistence config", () => {
  it("enables history by default and honors explicit values", () => {
    expect(activityHistoryEnabled({})).toBe(true);
    expect(
      activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: "true" }),
    ).toBe(true);
    expect(
      activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: "false" }),
    ).toBe(false);
    expect(activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: " TRUE " })).toBe(true);
    expect(activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: " " })).toBe(true);
    expect(activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: false })).toBe(false);
    expect(activityHistoryEnabled({ GATEWAY_ACTIVITY_HISTORY: "invalid" })).toBe(false);
  });
});

describe("activity API", () => {
  it("requires authentication and sets no-store", async () => {
    const response = await SELF.fetch(`${BASE}/api/activity`);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("persists an event and returns it with a stable id, no owner id, and no-store", async () => {
    const user = await createUser("activity-persist");
    const ownerId = await userIdByEmail(user.email);
    const at = 1_700_000_000_000;
    await persistActivity(env, {
      at,
      ownerId,
      type: "device.registered",
      deviceId: "dev-1",
    });

    const { status, headers, body: raw } = await getActivity(user.sessionToken);
    const body = activityResponse.parse(raw);
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(body.enabled).toBe(true);
    expect(body.nextCursor).toBeNull();
    expect(body.events).toHaveLength(1);

    const event = body.events[0];
    expect(event.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(event.ownerId).toBeUndefined();
    expect(event.type).toBe("device.registered");
    expect(event.deviceId).toBe("dev-1");
    expect(event.at).toBe(at);
  });

  it("scopes events to the authenticated owner", async () => {
    const owner = await createUser("activity-owner");
    const other = await createUser("activity-other");
    const ownerId = await userIdByEmail(owner.email);
    await persistActivity(env, {
      at: 1_700_000_000_001,
      ownerId,
      type: "device.registered",
      deviceId: "dev-owner",
    });

    const { body } = await getActivity(other.sessionToken);
    expect(activityResponse.parse(body).events).toHaveLength(0);
  });

  it("paginates newest-first by at and id keyset without dup or skip", async () => {
    const user = await createUser("activity-pages");
    const ownerId = await userIdByEmail(user.email);

    const ids = [
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000003",
      "00000000-0000-4000-8000-000000000004",
      "00000000-0000-4000-8000-000000000005",
    ];
    const times = [1000, 2000, 2000, 4000, 5000];
    for (let i = 0; i < ids.length; i++) {
      await insertActivityRow(ownerId, times[i], ids[i], "device.connected", {
        deviceId: `dev-${i}`,
      });
    }

    const collected: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 3; page++) {
      const query = cursor
        ? `?limit=2&cursor=${encodeURIComponent(cursor)}`
        : "?limit=2";
      const { body: raw } = await getActivity(user.sessionToken, query);
      const body = activityResponse.parse(raw);
      for (const event of body.events) collected.push(String(event.id));
      cursor = body.nextCursor;
    }

    expect(collected).toEqual([
      ids[4],
      ids[3],
      ids[2],
      ids[1],
      ids[0],
    ]);
  });

  it("rejects invalid limit and cursor values", async () => {
    const user = await createUser("activity-validation");

    for (const query of [
      "?limit=0",
      "?limit=101",
      "?limit=abc",
      "?limit=1e1",
      "?cursor=not-valid",
      `?cursor=${"a".repeat(129)}`,
      `?cursor=${btoa("8640000000000001:00000000-0000-4000-8000-000000000001")}`,
    ]) {
      const { status, headers } = await getActivity(user.sessionToken, query);
      expect(status).toBe(400);
      expect(headers.get("cache-control")).toBe("no-store");
    }
  });
});
