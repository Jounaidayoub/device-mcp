import type { DBAdapter, DBTransactionAdapter, Where } from "better-auth";
import { z } from "zod";
import type { ActivityEvent, GatewayActivity } from "./events";

type OAuthEvent = Extract<ActivityEvent, { oauthAppId: string }>;

const consentSelector = z.tuple([z.object({
  field: z.literal("id"),
  value: z.string(),
  operator: z.literal("eq").optional(),
})]);
const oauthRecord = z.object({
  clientId: z.string(),
  userId: z.string().catch("").default(""),
});
const revokedAt = z.date();

function consentId(where: Where[] | undefined): string | undefined {
  return consentSelector.safeParse(where).data?.[0].value;
}

function observeWrites(
  adapter: DBTransactionAdapter,
  publish: (event: OAuthEvent) => void,
): DBTransactionAdapter {
  function project(type: OAuthEvent["type"], record: unknown): OAuthEvent | undefined {
    const parsed = oauthRecord.safeParse(record);
    if (!parsed.success) return;
    const { clientId: oauthAppId, userId: ownerId } = parsed.data;
    if (ownerId || type === "oauth.client_registered") {
      return { type, at: Date.now(), ownerId, oauthAppId };
    }
  }

  function report(type: OAuthEvent["type"], record: unknown): void {
    const event = project(type, record);
    if (event) publish(event);
  }

  let observedConsent: { id: string; event: OAuthEvent } | undefined;
  return {
    ...adapter,
    async create<T extends Record<string, unknown>, R = T>(input: {
      model: string;
      data: Omit<T, "id">;
      select?: string[];
      forceAllowId?: boolean;
    }): Promise<R> {
      const record = await adapter.create<T, R>(input);
      if (input.model === "oauthConsent") report("oauth.consent_stored", record);
      if (input.model === "oauthClient") report("oauth.client_registered", record);
      return record;
    },
    async update<T>(input: Parameters<DBAdapter["update"]>[0]): Promise<T | null> {
      const record = await adapter.update<T>(input);
      if (input.model === "oauthConsent") report("oauth.consent_updated", record);
      return record;
    },
    async findOne<T>(input: Parameters<DBAdapter["findOne"]>[0]): Promise<T | null> {
      const record = await adapter.findOne<T>(input);
      if (input.model === "oauthConsent") {
        const id = consentId(input.where);
        const event = id ? project("oauth.consent_removed", record) : undefined;
        observedConsent = id && event ? { id, event } : undefined;
      }
      return record;
    },
    async delete(input) {
      await adapter.delete(input);
      if (input.model === "oauthConsent" && observedConsent &&
        consentId(input.where) === observedConsent.id) {
        publish({ ...observedConsent.event, at: Date.now() });
        observedConsent = undefined;
      }
    },
    async incrementOne<T>(input: Parameters<DBAdapter["incrementOne"]>[0]): Promise<T | null> {
      const record = await adapter.incrementOne<T>(input);
      if (input.model === "oauthRefreshToken" && revokedAt.safeParse(input.set?.revoked).success) {
        report("oauth.refresh_revoked", record);
      }
      return record;
    },
  };
}

export function observeOAuthWrites(adapter: DBAdapter, activity: GatewayActivity): DBAdapter {
  function publish(event: OAuthEvent): void {
    try {
      activity.publish(event);
    } catch {}
  }
  return {
    ...observeWrites(adapter, publish),
    async transaction(callback) {
      let events: OAuthEvent[] = [];
      const result = await adapter.transaction((transaction) => {
        events = [];
        return callback(observeWrites(transaction, (event) => events.push(event)));
      });
      for (const event of events) publish(event);
      return result;
    },
  };
}
