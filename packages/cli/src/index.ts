#!/usr/bin/env node
import { hostname } from "node:os";
import { createDeviceHost, connectDevice } from "@device-mcp/host";
import { pollForSessionToken, requestDeviceCode } from "./auth.js";
import { credentialPath, readCredential, resolveGatewayUrl, saveCredential } from "./config.js";
import { registerDevice } from "./register.js";

const DEFAULT_CLIENT_ID = "device-mcp-cli";
const usage = `Usage: device-mcp <command> [--gateway-url <url>] [--name <name>]
Commands:
  run     device-code auth, register, connect host
  status  show credential path and device id
  logout  delete credential file`;

async function deviceCodeAuth(gatewayUrl: string, clientId: string): Promise<string> {
  const code = await requestDeviceCode({ gatewayUrl, clientId });
  console.log(`open ${code.verificationUriComplete}`);
  console.log(`enter user code ${code.userCode}`);
  return pollForSessionToken({ gatewayUrl, deviceCode: code.deviceCode, clientId, intervalSeconds: code.interval, expiresInSeconds: code.expiresIn });
}

async function run(gatewayUrl: string, name?: string): Promise<void> {
  let cred = await readCredential();
  if (!cred?.deviceToken || cred.gatewayUrl !== gatewayUrl) {
    const sessionToken = await deviceCodeAuth(gatewayUrl, DEFAULT_CLIENT_ID);
    const registered = await registerDevice({ gatewayUrl, sessionToken, name: name ?? hostname(), platform: process.platform });
    await saveCredential({ gatewayUrl, sessionToken, deviceId: registered.id, deviceToken: registered.token, deviceName: registered.name, platform: registered.platform });
    cred = await readCredential();
    console.log(`device ${registered.id} registered`);
  }
  const deviceId = cred?.deviceId;
  const deviceToken = cred?.deviceToken;
  const deviceName = cred?.deviceName ?? hostname();
  if (!deviceId || !deviceToken) throw new Error("no device credential");
  const host = createDeviceHost({ id: deviceId, name: deviceName });
  const handle = connectDevice({ gatewayUrl, deviceId, token: deviceToken, host });
  console.log(`connected as ${deviceId}, ctrl-c to exit`);
  await new Promise<void>((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  handle.close();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "";
  const get = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i+1] : undefined; };
  const gatewayUrl = resolveGatewayUrl(get("--gateway-url"));
  if (!command || command === "--help" || command === "-h") { console.log(usage); return; }
  if (command === "run") { await run(gatewayUrl, get("--name")); return; }
  if (command === "status") {
    const cred = await readCredential();
    console.log(JSON.stringify({ path: credentialPath(), deviceId: cred?.deviceId ?? null, name: cred?.deviceName ?? null, gatewayUrl: cred?.gatewayUrl ?? null }));
    return;
  }
  if (command === "logout") {
    const { rm } = await import("node:fs/promises");
    await rm(credentialPath(), { force: true });
    console.log(`removed ${credentialPath()}`);
    return;
  }
  console.error(usage);
  process.exit(1);
}

main().catch((e: unknown) => { console.error(`error: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
