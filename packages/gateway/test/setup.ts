import { applyD1Migrations, evictAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll } from "vitest";

interface TestEnv {
  DB: D1Database;
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
}

beforeAll(async () => {
  const miniflareEnv = env as unknown as TestEnv;
  await applyD1Migrations(miniflareEnv.DB, miniflareEnv.TEST_MIGRATIONS);
});

afterEach(async () => {
  await evictAllDurableObjects({ webSockets: "close" });
});
