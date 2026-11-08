#!/usr/bin/env node
import { hostname } from "node:os";
import { createDeviceHost, connectDevice } from "@device-mcp/host";
import { login, pollForSessionToken, requestDeviceCode, signup } from "./auth.js";
import {
  credentialPath,
  readCredential,
  resolveGatewayUrl,
  saveCredential,
} from "./config.js";
import { registerDevice } from "./register.js";

const DEFAULT_CLIENT_ID = "device-mcp-cli";

const usage = `Usage: device-mcp <command> [options]

Commands:
  signup          Create account, store session token
  login           Sign in with email/password, store session token
  device-code     Start device authorization (RFC 8628), store session token
  save-credential Save device credential JSON to platform config dir
  run             Authenticate if needed, register device, connect host

Options:
  --gateway-url <url>   Gateway base URL (or GATEWAY_URL env var)
  --email <email>       Email for signup/login
  --password <secret>   Password for signup/login
  --name <name>         Display name for signup / device name for register
  --id <id>             Device id for save-credential
  --device-token <t>    Device token for save-credential
  --session-token <t>   Session token for save-credential
  --platform <p>        Platform for device registration (default: current)
  --client-id <id>      Client id for device-code (default: device-mcp-cli)

Environment:
  GATEWAY_URL  Gateway base URL, for example https://device-mcp.example.com

Credential is stored as JSON at the platform config dir:
  credential.json under device-mcp`;

interface Flags {
  command: string;
  values: Map<string, string>;
}

function parseArgs(argv: string[]): Flags {
  const command = argv[2] ?? "";
  const values = new Map<string, string>();
  for (let i = 3; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key && key.startsWith("--") && value !== undefined) {
      values.set(key.slice(2), value);
    }
  }
  return { command, values };
}

function required(values: Map<string, string>, key: string): string {
  const value = values.get(key);
  if (!value) {
    throw new Error(`missing required option --${key}`);
  }
  return value;
}

async function commandSignup(values: Map<string, string>): Promise<void> {
  const gatewayUrl = resolveGatewayUrl(values.get("gateway-url"));
  const sessionToken = await signup({
    gatewayUrl,
    email: required(values, "email"),
    password: required(values, "password"),
    name: values.get("name"),
  });
  const path = await saveCredential({ gatewayUrl, sessionToken });
  console.log(`session token stored at ${path}`);
}

async function commandLogin(values: Map<string, string>): Promise<void> {
  const gatewayUrl = resolveGatewayUrl(values.get("gateway-url"));
  const sessionToken = await login({
    gatewayUrl,
    email: required(values, "email"),
    password: required(values, "password"),
  });
  const path = await saveCredential({ gatewayUrl, sessionToken });
  console.log(`session token stored at ${path}`);
}

async function authorizeWithDeviceCode(
  gatewayUrl: string,
  clientId: string,
): Promise<string> {
  const code = await requestDeviceCode({ gatewayUrl, clientId });
  console.log(`open ${code.verificationUriComplete}`);
  console.log(`enter user code ${code.userCode}`);
  return pollForSessionToken({
    gatewayUrl,
    deviceCode: code.deviceCode,
    clientId,
    intervalSeconds: code.interval,
    expiresInSeconds: code.expiresIn,
  });
}

async function commandDeviceCode(values: Map<string, string>): Promise<void> {
  const gatewayUrl = resolveGatewayUrl(values.get("gateway-url"));
  const clientId = values.get("client-id") ?? DEFAULT_CLIENT_ID;
  const sessionToken = await authorizeWithDeviceCode(gatewayUrl, clientId);
  const path = await saveCredential({ gatewayUrl, sessionToken });
  console.log(`session token stored at ${path}`);
}

async function commandSaveCredential(
  values: Map<string, string>,
): Promise<void> {
  const gatewayUrl = resolveGatewayUrl(values.get("gateway-url"));
  const path = await saveCredential({
    gatewayUrl,
    sessionToken: values.get("session-token"),
    deviceId: required(values, "id"),
    deviceToken: required(values, "device-token"),
    deviceName: values.get("name"),
    platform: values.get("platform"),
  });
  console.log(`credential saved at ${path}`);
}

async function commandRun(values: Map<string, string>): Promise<void> {
  const gatewayUrl = resolveGatewayUrl(values.get("gateway-url"));
  let credential = await readCredential();
  const hasDeviceToken = Boolean(
    credential?.deviceToken && credential?.deviceId,
  );
  const matchingGateway =
    credential?.gatewayUrl === gatewayUrl || !credential?.gatewayUrl;
  if (!hasDeviceToken || !matchingGateway) {
    let sessionToken = credential?.sessionToken;
    if (!sessionToken || !matchingGateway) {
      const clientId = values.get("client-id") ?? DEFAULT_CLIENT_ID;
      sessionToken = await authorizeWithDeviceCode(gatewayUrl, clientId);
      await saveCredential({ gatewayUrl, sessionToken });
    }
    const name = values.get("name") ?? hostname();
    const platform = values.get("platform") ?? process.platform;
    const registered = await registerDevice({
      gatewayUrl,
      sessionToken,
      name,
      platform,
    });
    const path = await saveCredential({
      gatewayUrl,
      sessionToken,
      deviceId: registered.id,
      deviceToken: registered.token,
      deviceName: registered.name,
      platform: registered.platform,
    });
    console.log(`device ${registered.id} registered, credential at ${path}`);
    credential = await readCredential();
  }
  const deviceId = credential?.deviceId;
  const deviceToken = credential?.deviceToken;
  const deviceName = credential?.deviceName ?? hostname();
  if (!deviceId || !deviceToken) {
    throw new Error("no device credential found");
  }
  const host = createDeviceHost({ id: deviceId, name: deviceName });
  const handle = connectDevice({
    gatewayUrl,
    deviceId,
    token: deviceToken,
    host,
  });
  console.log(`connected as ${deviceId}, press ctrl-c to exit`);
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  handle.close();
}

async function main(): Promise<void> {
  const { command, values } = parseArgs(process.argv);
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  switch (command) {
    case "signup":
      await commandSignup(values);
      return;
    case "login":
      await commandLogin(values);
      return;
    case "device-code":
      await commandDeviceCode(values);
      return;
    case "save-credential":
      await commandSaveCredential(values);
      return;
    case "run":
      await commandRun(values);
      return;
    default:
      console.error(usage);
      process.exit(1);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`error: ${message}`);
  process.exit(1);
});
