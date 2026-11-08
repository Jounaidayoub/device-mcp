import { createDeviceHost } from "@device-mcp/host";
import { helpText, parseArgs } from "./args.js";
import { clearCredential, credentialPath, loadCredential } from "./credentials.js";
import { pairDevice } from "./pair.js";
import { runHttpTransport, runWsTransport } from "./transport.js";

const options = parseArgs(process.argv);

if (options.help || options.command === "help") {
  console.log(helpText);
} else if (options.command === "status") {
  const credential = await loadCredential();
  if (!credential) {
    console.log(`No credential at ${credentialPath()}. Run: device-mcp pair --token <setup-token>`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ ...credential, credential: "[redacted]", path: credentialPath() }, null, 2));
  }
} else if (options.command === "unpair") {
  await clearCredential();
  console.log(`Removed credential at ${credentialPath()}.`);
} else if (options.command === "pair") {
  if (!options.token) {
    console.error(helpText);
    process.exitCode = 2;
  } else {
    const credential = await pairDevice({ token: options.token, gateway: options.gateway, pairingUrl: options.pairingUrl, name: options.name });
    const host = createDeviceHost({ id: credential.deviceId, name: credential.name, ownerId: credential.ownerId });
    console.log(`device-mcp running as ${credential.name} (${credential.deviceId}) mode=${options.mode}`);
    if (options.mode === "http") await runHttpTransport(host, options.port, process.env.DEVICE_MCP_TOKEN);
    else await runWsTransport(host, credential.gatewayUrl, credential.credential);
  }
} else {
  const credential = await loadCredential();
  if (!credential) {
    console.error(`No credential at ${credentialPath()}. Run: device-mcp pair --token <setup-token>`);
    process.exitCode = 1;
  } else {
    const host = createDeviceHost({ id: credential.deviceId, name: credential.name, ownerId: credential.ownerId });
    console.log(`device-mcp running as ${credential.name} (${credential.deviceId}) mode=${options.mode}`);
    if (options.mode === "http") await runHttpTransport(host, options.port, process.env.DEVICE_MCP_TOKEN);
    else await runWsTransport(host, options.gateway !== "http://127.0.0.1:7331" ? options.gateway : credential.gatewayUrl, credential.credential);
  }
}
