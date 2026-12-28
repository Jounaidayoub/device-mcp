import { listenDaemon, type DaemonStatus } from "@device-mcp/client";
import {
  daemonConfigDir,
  isRegisteredCredential,
  readCredentialFile,
} from "./config.js";
import {
  createDaemonService,
  type RunDaemonOptions,
} from "./service.js";

export { daemonConfigDir };
export type { RunDaemonOptions };
export type { DaemonLog, DaemonStatus } from "@device-mcp/client";

export async function readStoppedStatus(): Promise<DaemonStatus> {
  const { credential } = await readCredentialFile();
  return {
    running: false,
    registered: isRegisteredCredential(credential),
    connected: false,
    gatewayUrl: credential?.gatewayUrl ?? null,
    deviceId: credential?.deviceId ?? null,
    name: credential?.deviceName ?? null,
  };
}

export async function runDaemon(
  options: RunDaemonOptions = {},
): Promise<void> {
  const service = createDaemonService(options.onEvent);
  const listener = await listenDaemon(service.handlers());
  const endpointFailure = listener.closed.then(() => {
    if (!service.isStopping()) throw new Error("Device MCP daemon IPC endpoint closed unexpectedly");
  });
  void endpointFailure.catch(() => {});
  let removeSignals: (() => void) | null = null;
  try {
    service.attach(listener);
    removeSignals = service.installSignalHandlers();
    await service.load();
    await service.activate();
    if (service.isStopping()) return await service.waitUntilStopped();
    if (options.resume !== false) {
      service.resumeIfNeeded();
    }
    options.onReady?.();
    await Promise.race([service.waitUntilStopped(), endpointFailure]);
  } catch (error) {
    removeSignals?.();
    await service.shutdown().catch(() => {});
    throw error;
  } finally {
    removeSignals?.();
  }
}
