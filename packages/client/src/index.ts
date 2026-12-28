import type { Duplex } from "node:stream";
import {
  requestOverConnection,
  serveConnection,
  type AuthorizationDetails,
  type DaemonHandlers,
  type DaemonMethods,
} from "./rpc.js";
import { connectUnix, listenUnix } from "./unix.js";
import { connectWindows, listenWindows } from "./windows.js";

export { DaemonAlreadyRunningError, DaemonUnavailableError } from "./errors.js";
export { lockUnixAutostart } from "./unix.js";
export { RpcError } from "./rpc.js";
export { daemonStatusSchema } from "./rpc.js";
export type {
  AuthorizationDetails,
  ConnectOptions,
  DaemonHandlers,
  DaemonLog,
  DaemonMethods,
  DaemonStatus,
} from "./rpc.js";

export async function requestDaemon<M extends keyof DaemonMethods>(
  method: M,
  params: DaemonMethods[M]["params"],
  options?: { signal?: AbortSignal; onAuthorization?: (details: AuthorizationDetails) => void },
): Promise<DaemonMethods[M]["result"]> {
  const connectTimeout = AbortSignal.timeout(process.platform === "win32" ? 10_000 : 3000);
  const setup = options?.signal ? AbortSignal.any([options.signal, connectTimeout]) : connectTimeout;
  const open = process.platform === "win32" ? connectWindows : connectUnix;
  const connection = await open(setup);
  try {
    return await requestOverConnection(connection, method, params, options);
  } finally {
    connection.destroy();
  }
}

export async function listenDaemon(handlers: DaemonHandlers) {
  const connections = new Set<Duplex>();
  let closing = false;
  const listen = process.platform === "win32" ? listenWindows : listenUnix;
  const endpoint = await listen((connection) => {
    if (closing || connections.size >= 32) {
      connection.destroy();
      return;
    }
    connections.add(connection);
    connection.once("close", () => connections.delete(connection));
    serveConnection(connection, handlers);
  });
  return {
    closed: endpoint.closed,
    async close() {
      if (closing) return endpoint.closed;
      closing = true;
      const deadline = setTimeout(() => {
        for (const connection of connections) connection.destroy();
      }, 1000);
      try {
        await endpoint.close();
      } finally {
        clearTimeout(deadline);
        for (const connection of connections) connection.destroy();
      }
    },
  };
}
