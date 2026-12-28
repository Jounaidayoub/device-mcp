import type { DBAdapter, DBTransactionAdapter, Where } from "better-auth";
import type { ActivityEvent, GatewayActivity } from "./events";

type OAuthEvent = Extract<ActivityEvent, { oauthAppId: string }>;

function consentId(where: Where[] | undefined): string | undefined {
  const selector = where?.length === 1 ? where[0] : undefined;
  if (selector?.field === "id" && typeof selector.value === "string" &&
    (selector.operator === undefined || selector.operator === "eq")) return selector.value;
}

function observeWrites(
  adapter: DBTransactionAdapter,
  publish: (event: OAuthEvent) => void,
): DBTransactionAdapter {
  function project(type: OAuthEvent["type"], record: unknown): OAuthEvent | undefined {
    if (!record || typeof record !== "object" || !("clientId" in record) ||
      typeof record.clientId !== "string") return;
    const ownerId = "userId" in record && typeof record.userId === "string" ? record.userId : "";
    if (ownerId || type === "oauth.client_registered") {
      return { type, at: Date.now(), ownerId, oauthAppId: record.clientId };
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
      if (input.model === "oauthRefreshToken" && input.set?.revoked instanceof Date) {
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
