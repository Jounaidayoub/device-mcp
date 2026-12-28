import { Hono } from "hono";
import { and, desc, eq, lt, or } from "drizzle-orm";
import { createAuth } from "../auth";
import { createDb } from "../db";
import { activity } from "../db/schema";
import { activityHistoryEnabled } from "../activity/config";
import type { Env } from "../env";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_CURSOR_LENGTH = 128;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Cursor {
  at: number;
  id: string;
}

function encodeCursor(at: number, id: string): string {
  return btoa(`${at}:${id}`)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(value: string): Cursor | null {
  if (value.length > MAX_CURSOR_LENGTH) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const separator = raw.lastIndexOf(":");
    if (separator === -1) return null;
    const atText = raw.slice(0, separator);
    const id = raw.slice(separator + 1);
    if (!/^\d+$/.test(atText)) return null;
    const at = Number(atText);
    if (!Number.isSafeInteger(at) || at < 0 || at > MAX_TIMESTAMP_MS) {
      return null;
    }
    if (!UUID_PATTERN.test(id)) return null;
    return { at, id };
  } catch {
    return null;
  }
}

function parseLimit(raw: string | undefined): number | null {
  if (raw === undefined) return DEFAULT_PAGE_SIZE;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    return null;
  }
  return value;
}

async function listActivity(
  env: Env,
  ownerId: string,
  limit: number,
  cursor: Cursor | null,
) {
  const db = createDb(env);
  const conditions = [eq(activity.ownerId, ownerId)];
  if (cursor) {
    const keyset = or(
      lt(activity.at, new Date(cursor.at)),
      and(eq(activity.at, new Date(cursor.at)), lt(activity.id, cursor.id)),
    );
    if (keyset) conditions.push(keyset);
  }
  return db
    .select()
    .from(activity)
    .where(and(...conditions))
    .orderBy(desc(activity.at), desc(activity.id))
    .limit(limit + 1);
}

export const activityRoutes = new Hono<{ Bindings: Env }>();

activityRoutes.get("/activity", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);

  const limit = parseLimit(c.req.query("limit"));
  if (limit === null) return c.json({ error: "invalid limit" }, 400);

  const cursorParam = c.req.query("cursor");
  let cursor: Cursor | null = null;
  if (cursorParam !== undefined) {
    cursor = decodeCursor(cursorParam);
    if (cursor === null) return c.json({ error: "invalid cursor" }, 400);
  }

  const rows = await listActivity(c.env, session.user.id, limit, cursor);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last
      ? encodeCursor(last.at.getTime(), last.id)
      : null;

  return c.json({
    enabled: activityHistoryEnabled(c.env),
    events: page.map((row) => ({ ...row.data, id: row.id })),
    nextCursor,
  });
});
