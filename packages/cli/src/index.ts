#!/usr/bin/env node
import { hostname } from "node:os";
import { DeviceAuthRejectedError } from "@device-mcp/core";
import { createDeviceHost, connectDevice, startMcpCatalog } from "@device-mcp/host";
import manifest from "../package.json" with { type: "json" };
import { pollForSessionToken, requestDeviceCode, signOut } from "./auth.js";
import { clearDeviceCredential, credentialPath, deviceRuntimeConfigFromEnv, mcpConfigPath, readCredential, readMcpServers, resolveGatewayUrl, saveCredential } from "./config.js";
import { registerDevice, revokeSelf } from "./register.js";

const DEFAULT_CLIENT_ID = "device-mcp-cli";
const usage = `Usage: device-mcp <command> [--gateway-url <url>] [--name <name>]
       device-mcp --version
Commands:
  run     device-code auth, register, connect host
  status  show credential path and device id
  revoke  revoke this device and clear the local credential
  logout  alias for revoke`;

async function deviceCodeAuth(gatewayUrl: string, clientId: string): Promise<string> {
  const code = await requestDeviceCode({ gatewayUrl, clientId });
  console.log(`open ${code.verificationUriComplete}`);
  console.log(`enter user code ${code.userCode}`);
  return pollForSessionToken({ gatewayUrl, deviceCode: code.deviceCode, clientId, intervalSeconds: code.interval, expiresInSeconds: code.expiresIn });
}

async function closeHost(
  host: { close?: () => Promise<void> | void },
  timeoutMs = 3000,
): Promise<void> {
  if (!host.close) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(host.close()),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch {
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function run(gatewayUrl: string, name?: string): Promise<void> {
  const runtime = deviceRuntimeConfigFromEnv();
  let cred = await readCredential();
  if (!cred?.deviceToken || cred.gatewayUrl !== gatewayUrl) {
    const sessionToken = await deviceCodeAuth(gatewayUrl, DEFAULT_CLIENT_ID);
    try {
      const registered = await registerDevice({ gatewayUrl, sessionToken, name: name ?? hostname(), platform: process.platform });
      await saveCredential({ gatewayUrl, deviceId: registered.id, deviceToken: registered.token, deviceName: registered.name, platform: registered.platform });
      console.log(`device ${registered.id} registered`);
    } finally {
      await signOut({ gatewayUrl, sessionToken });
    }
    cred = await readCredential();
  }
  const deviceId = cred?.deviceId;
  const deviceToken = cred?.deviceToken;
  const deviceName = cred?.deviceName ?? hostname();
  if (!deviceId || !deviceToken) throw new Error("no device credential");
  const catalog = await startMcpCatalog({
    readConfig: readMcpServers,
    configPath: mcpConfigPath(),
    onError: (name, error) => console.error(`mcp server ${name} skipped: ${error instanceof Error ? error.message : String(error)}`),
    onConfigError: (error) => console.error(`mcp config error: ${error instanceof Error ? error.message : String(error)}`),
  });
  for (const executor of catalog.executors()) console.log(`mcp ${executor.name}: ${executor.tools.length} tools`);
  const host = createDeviceHost({
    id: deviceId,
    name: deviceName,
    cwd: runtime.cwd,
    mcpCatalog: catalog,
    maxInlineOutputBytes: runtime.maxInlineOutputBytes,
    ...(runtime.spillDir !== undefined ? { spillDir: runtime.spillDir } : {}),
  });
  let resolveFatal: (error: Error) => void = () => {};
  const fatal = new Promise<Error>((resolve) => { resolveFatal = resolve; });
  const handle = connectDevice({
    gatewayUrl,
    deviceId,
    token: deviceToken,
    host,
    onFatal: (error) => resolveFatal(error),
    onOpen: () => console.log(`connected as ${deviceId}, ctrl-c to exit`),
    pingIntervalMs: runtime.pingIntervalMs,
    pongTimeoutMs: runtime.pongTimeoutMs,
  });
  const reloadOnHup = () => {
    void catalog.reload().catch((error) => {
      console.error(`mcp reload failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  process.on("SIGHUP", reloadOnHup);
  const interrupted = new Promise<"interrupted">((resolve) => {
    process.once("SIGINT", () => resolve("interrupted"));
    process.once("SIGTERM", () => resolve("interrupted"));
  });
  const outcome = await Promise.race([
    fatal.then((error) => ({ type: "fatal" as const, error })),
    interrupted.then(() => ({ type: "signal" as const })),
  ]);
  process.off("SIGHUP", reloadOnHup);
  handle.close();
  await closeHost(host);
  if (outcome.type !== "fatal") return;
  if (outcome.error instanceof DeviceAuthRejectedError) {
    await clearDeviceCredential();
    console.error("device was revoked; the next run will re-register");
    process.exit(1);
  }
  console.error(`error: ${outcome.error.message}`);
  process.exit(1);
}

async function revoke(): Promise<void> {
  const cred = await readCredential();
  const confirmed = cred?.deviceToken
    ? await revokeSelf({ gatewayUrl: cred.gatewayUrl, deviceToken: cred.deviceToken })
    : true;
  await clearDeviceCredential();
  if (!confirmed) console.error("server revoke was not confirmed");
  console.log(`cleared ${credentialPath()}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "";
  const get = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i+1] : undefined; };
  if (!command || command === "--help" || command === "-h") { console.log(usage); return; }
  if (command === "--version") { console.log(manifest.version); return; }
  if (command === "run") { await run(resolveGatewayUrl(get("--gateway-url")), get("--name")); return; }
  if (command === "status") {
    const cred = await readCredential();
    console.log(JSON.stringify({ path: credentialPath(), deviceId: cred?.deviceId ?? null, name: cred?.deviceName ?? null, gatewayUrl: cred?.gatewayUrl ?? null }));
    return;
  }
  if (command === "revoke" || command === "logout") { await revoke(); return; }
  console.error(usage);
  process.exit(1);
}

main().catch((e: unknown) => { console.error(`error: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
