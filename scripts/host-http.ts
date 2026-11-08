import { createDeviceHost } from "../packages/host/dist/host.js";
import { startDeviceHttpServer } from "../packages/transport/dist/http-server.js";

const port = Number(process.env.PORT ?? 7399);
const id = process.env.HOST_ID ?? "live-laptop";
const name = process.env.HOST_NAME ?? id;
const ownerId = process.env.HOST_OWNER ?? "stub-user";
const cwd = process.env.HOST_CWD ?? process.env.HOME ?? "/tmp";
const token = process.env.DEVICE_MCP_TOKEN ?? undefined;

const host = createDeviceHost({ id, name, ownerId, cwd });
const server = await startDeviceHttpServer(host, { host: "127.0.0.1", port, token });
console.log(`device http host ${id} on ${server.url} cwd=${cwd}`);

const stop = async () => {
  await server.close();
  process.exit(0);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
