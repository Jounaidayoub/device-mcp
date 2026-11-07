import { serve } from "@hono/node-server";
import { startWsGatewayServer } from "@device-mcp/transport";
import { createApp, seedRegistry } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const registry = seedRegistry();
const app = createApp(registry);

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`device-mcp gateway listening on http://localhost:${info.port}`);
  console.log(`  POST /mcp   MCP 2026-07-28 (list_devices + read/bash/edit/write)`);
  console.log(`  GET  /health`);
  console.log(`  GET  /ws     device WebSocket channel (hello/call/result)`);
  console.log(`  /api/auth/* + /.well-known/*  Better Auth (mcp plugin)`);
  const stub = process.env.AUTH_STUB === "1";
  console.log(
    stub
      ? `Auth stub: x-sub header (AUTH_STUB=1).`
      : `Auth: Bearer MCP access token verified against local JWKS.`,
  );
});

const gateway = await startWsGatewayServer({
  httpServer: server as never,
  path: "/ws",
  token: process.env.WS_TOKEN,
  onHello: (info) => {
    registry.register({ info, connection: gateway.connectionFor(info.id) });
  },
});

console.log(`ws gateway url ${gateway.url}`);
