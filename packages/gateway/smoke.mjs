import { serve } from "@hono/node-server";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceRegistry } from "/home/light/projects/device-mcp-clean/packages/core/dist/index.js";
import { createApp } from "/home/light/projects/device-mcp-clean/packages/gateway/dist/app.js";
import {
  createDeviceHost,
  createHostConnection,
} from "/home/light/projects/device-mcp-clean/packages/host/dist/index.js";

const dir = mkdtempSync(join(tmpdir(), "e2e-"));
writeFileSync(join(dir, "hello.txt"), "from host fs\n");
const host = createDeviceHost({ id: "host-device", ownerId: "stub-user", cwd: dir });
const registry = new DeviceRegistry();
registry.register({ info: host.info, connection: createHostConnection(host) });

const app = createApp(registry);
await new Promise((resolve) => {
  serve({ fetch: app.fetch, port: 3752 }, () => {
    console.log(JSON.stringify({ dir, ready: true }));
    resolve();
  });
});
