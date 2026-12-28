import { spawn } from "node:child_process";
import { chmodSync, constants } from "node:fs";
import { access, lstat, mkdir, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DaemonAlreadyRunningError, DaemonUnavailableError, errorCode } from "./errors.js";

function runtimeDirectory(): string {
  const override = process.env.DEVICE_MCP_RUNTIME_DIR?.trim();
  if (override) {
    if (!isAbsolute(override)) throw new Error("DEVICE_MCP_RUNTIME_DIR must be an absolute path");
    return resolve(override);
  }
  return join(userInfo().homedir, ".device-mcp-runtime");
}

async function socketPath(create: boolean): Promise<string> {
  const uid = process.geteuid!();
  const requested = runtimeDirectory();
  let directory: string;
  try {
    const parent = await realpath(dirname(requested));
    for (let ancestor = parent; ; ancestor = dirname(ancestor)) {
      const info = await lstat(ancestor);
      if (!info.isDirectory() || (info.uid !== uid && info.uid !== 0) ||
          ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)) {
        throw new Error("Device MCP runtime directory has an unsafe parent directory");
      }
      if (ancestor === dirname(ancestor)) break;
    }
    directory = join(parent, basename(requested));
    if (create) {
      await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
        if (errorCode(error) !== "EEXIST") throw error;
      });
    }
    const entry = await lstat(directory);
    if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o077) !== 0) {
      throw new Error("Device MCP runtime directory must be private and owned by the current user");
    }
  } catch (error) {
    if (!create && errorCode(error) === "ENOENT") throw new DaemonUnavailableError();
    throw error;
  }
  const path = join(directory, "daemon.sock");
  if (Buffer.byteLength(path) > 103) throw new Error("Device MCP runtime socket path is too long; use a shorter DEVICE_MCP_RUNTIME_DIR");
  return path;
}

async function acquireLock(path: string): Promise<FileHandle> {
  const lock = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const entry = await lock.stat();
    if (!entry.isFile() || entry.uid !== process.geteuid!() || (entry.mode & 0o077) !== 0 || entry.nlink !== 1) {
      throw new Error("Device MCP daemon lock must be a private regular file");
    }
    const mac = process.platform === "darwin";
    const command = mac ? "/usr/bin/perl" : await linuxFlock();
    const args = mac
      ? ["-MFcntl=:flock", "-e", "open(my $lock, '<&=3') or exit 2; flock($lock, LOCK_EX | LOCK_NB) or exit($!{EWOULDBLOCK} ? 1 : 2);"]
      : ["-n", "-E", "73", "3"];
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ["ignore", "ignore", "ignore", lock.fd],
        signal: AbortSignal.timeout(3000),
      });
      child.on("error", (error: unknown) => {
        reject(new Error(`Device MCP could not run the OS lock helper (${command})`, { cause: error }));
      });
      child.on("exit", resolve);
    });
    if (code === (mac ? 1 : 73)) throw new DaemonAlreadyRunningError();
    if (code !== 0) throw new Error("Device MCP could not acquire the daemon lock");
    return lock;
  } catch (error) {
    await lock.close();
    throw error;
  }
}

async function linuxFlock(): Promise<string> {
  for (const command of ["/usr/bin/flock", "/bin/flock"]) {
    try {
      await access(command, constants.X_OK);
      return command;
    } catch {}
  }
  throw new Error("Device MCP requires the system util-linux flock utility");
}

export async function connectUnix(signal?: AbortSignal): Promise<Socket> {
  const path = await socketPath(false);
  try {
    const entry = await lstat(path);
    if (!entry.isSocket() || entry.uid !== process.geteuid!()) {
      throw new Error("Device MCP runtime socket path is already occupied by an unexpected file");
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new DaemonUnavailableError();
    throw error;
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      socket.off("close", onClose);
      socket.off("error", onError);
      socket.off("connect", onConnect);
    };
    const cancel = () => {
      cleanup();
      socket.destroy();
      reject(signal?.reason);
    };
    const onClose = () => {
      cleanup();
      reject(new DaemonUnavailableError());
    };
    const onError = (error: Error) => {
      cleanup();
      if (["ENOENT", "ECONNREFUSED"].includes(errorCode(error) ?? "")) {
        reject(new DaemonUnavailableError());
      } else {
        reject(error);
      }
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    socket.once("close", onClose);
    socket.once("error", onError);
    socket.once("connect", onConnect);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function listenUnix(accept: (socket: Socket) => void) {
  const path = await socketPath(true);
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    accept(socket);
  });
  const lock = await acquireLock(join(dirname(path), "daemon.lock"));
  server.maxConnections = 32;
  try {
    const entry = await lstat(path).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
      return null;
    });
    if (entry) {
      if (!entry.isSocket() || entry.uid !== process.geteuid!()) {
        throw new Error("Device MCP runtime socket path is already occupied by an unexpected file");
      }
      const active = await connectUnix(AbortSignal.timeout(1000)).catch((error: unknown) => {
        if (!(error instanceof DaemonUnavailableError)) throw error;
        return null;
      });
      if (active) {
        active.destroy();
        throw new DaemonAlreadyRunningError();
      }
      await unlink(path).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        try {
          chmodSync(path, 0o600);
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await lock.close();
    throw error;
  }
  let failure: Error | undefined;
  const closed = new Promise<void>((resolve, reject) => {
    server.once("close", () => {
      void lock.close().then(() => failure ? reject(failure) : resolve(), reject);
    });
    server.on("error", (error) => {
      failure ??= error;
      if (server.listening) server.close();
      for (const socket of sockets) socket.destroy();
    });
  });
  return {
    closed,
    close() {
      if (server.listening) server.close();
      return closed;
    },
  };
}

export async function lockUnixAutostart(): Promise<() => Promise<void>> {
  const path = await socketPath(true);
  try {
    const lock = await acquireLock(join(dirname(path), "autostart.lock"));
    return () => lock.close();
  } catch (error) {
    if (error instanceof DaemonAlreadyRunningError) {
      throw new Error("Another Device MCP autostart command is running");
    }
    throw error;
  }
}
