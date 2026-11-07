import { serve } from "@hono/node-server";
import { createApp, seedRegistry } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const app = createApp(seedRegistry());

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`device-mcp gateway listening on http://localhost:${info.port}`);
  console.log(`  POST /mcp   MCP 2026-07-28 (list_devices + read/bash/edit/write)`);
  console.log(`  GET  /health`);
  console.log(`  GET  /ws     stub (501) — WS adapter pending`);
  console.log(`Auth stub: header x-sub, or Authorization: Bearer dev:<sub>, default stub-user.`);
});
