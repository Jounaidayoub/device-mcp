import { createDb } from "../db";
import { activity } from "../db/schema";
import type { Env } from "../env";
import { activityHistoryEnabled } from "./config";
import type { ActivityEvent } from "./events";

export async function persistActivity(
  env: Env,
  event: ActivityEvent,
): Promise<void> {
  if (!activityHistoryEnabled(env)) return;
  const { ownerId, ...data } = event;
  await createDb(env).insert(activity).values({
    id: crypto.randomUUID(),
    at: new Date(event.at),
    type: event.type,
    ownerId,
    data,
  });
}
