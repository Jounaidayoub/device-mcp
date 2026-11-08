import { createDeviceHost, connectDevice } from "../../host/dist/index.js";

const gatewayUrl =
  process.env.GATEWAY_URL ??
  "https://device-mcp-gateway.jounaidayoub1.workers.dev";
const deviceId = process.env.DEVICE_ID;
const token = process.env.DEVICE_TOKEN;
const name = process.env.DEVICE_NAME ?? "cast-device";

if (!deviceId || !token) {
  console.error("DEVICE_ID and DEVICE_TOKEN are required");
  process.exit(1);
}

const host = createDeviceHost({ id: deviceId, name, cwd: process.cwd() });
const handle = connectDevice({ gatewayUrl, deviceId, token, host });
console.log(`cast-device ${deviceId} connected to ${gatewayUrl}`);

function shutdown() {
  handle.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
