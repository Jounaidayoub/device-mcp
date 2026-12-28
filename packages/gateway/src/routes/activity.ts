import { Hono } from "hono";
import { and, desc, eq, lt, or } from "drizzle-orm";
import { z } from "zod";
import { createAuth } from "../auth";
import { createDb } from "../db";
import { activity } from "../db/schema";
import { activityHistoryEnabled } from "../activity/config";
import { activityDataSchema } from "../activity/events";
import type { Env } from "../env";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_CURSOR_LENGTH = 128;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decimal = z.string().regex(/^\d+$/).transform(Number);
const cursorParts = z.tuple([
  decimal.pipe(z.int().min(0).max(MAX_TIMESTAMP_MS)),
  z.string().regex(UUID_PATTERN),
]);
const limitSchema = decimal.pipe(z.int().min(1).max(MAX_PAGE_SIZE)).default(DEFAULT_PAGE_SIZE);
const cursorSchema = z.string().max(MAX_CURSOR_LENGTH)
  .transform((value, ctx) => {
    try {
      return atob(value.replace(/-/g, "+").replace(/_/g, "/")).split(":");
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid cursor encoding" });
      return z.NEVER;
    }
  })
  .pipe(cursorParts)
  .transform(([at, id]) => ({ at, id }));
type Cursor = z.output<typeof cursorSchema>;

function encodeCursor(at: number, id: string): string {
  return btoa(`${at}:${id}`)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function listActivity(
  env: Env,
  ownerId: string,
  limit: number,
  cursor: Cursor | undefined,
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

  const parsedLimit = limitSchema.safeParse(c.req.query("limit"));
  if (!parsedLimit.success) return c.json({ error: "invalid limit" }, 400);
  const parsedCursor = cursorSchema.optional().safeParse(c.req.query("cursor"));
  if (!parsedCursor.success) return c.json({ error: "invalid cursor" }, 400);

  const limit = parsedLimit.data;
  const rows = await listActivity(c.env, session.user.id, limit, parsedCursor.data);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last
      ? encodeCursor(last.at.getTime(), last.id)
      : null;

  return c.json({
    enabled: activityHistoryEnabled(c.env),
    events: page.flatMap((row) => {
      const event = activityDataSchema.safeParse(row.data);
      return event.success ? [{ ...event.data, id: row.id }] : [];
    }),
    nextCursor,
  });
});
