import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute, join, resolve } from "node:path";
import { Duplex } from "node:stream";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { DaemonAlreadyRunningError, DaemonUnavailableError, errorCode } from "./errors.js";
import { WINDOWS_PIPE_HELPER_SOURCE } from "./windows-helper.js";

const READY = 1, OPEN = 2, DATA = 3, CLOSE = 4, READ = 5, ERROR = 6, SHUTDOWN = 7, DRAIN = 8;
const CHUNK = 16 * 1024, MAX_FRAME = 64 * 1024, MAX_CLIENTS = 32;
const SOURCE_ENV = "DEVICE_MCP_WINDOWS_PIPE_HELPER_SOURCE";
const MODE_ENV = "DEVICE_MCP_HELPER_MODE";
const SCOPE_ENV = "DEVICE_MCP_HELPER_SCOPE";
const helperTypeSchema = z.number().int().min(READY).max(DRAIN);
const helperErrorCodeSchema = z.number().int().min(0).max(3);
const POWERSHELL_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$b = [Convert]::FromBase64String($env:DEVICE_MCP_WINDOWS_PIPE_HELPER_SOURCE)
$m = New-Object IO.MemoryStream(,$b)
$g = New-Object IO.Compression.GZipStream($m,[IO.Compression.CompressionMode]::Decompress)
$r = New-Object IO.StreamReader($g,[Text.Encoding]::UTF8)
$s = $r.ReadToEnd()
$r.Dispose()
$g.Dispose()
$m.Dispose()
Add-Type -TypeDefinition $s -Language CSharp -ReferencedAssemblies @('System.dll','System.Core.dll')
$c = [DeviceMcp.PipeHelper]::Run()
exit $c`;
const ENCODED_SCRIPT = Buffer.from(POWERSHELL_SCRIPT, "utf16le").toString("base64");
const EMPTY = Buffer.alloc(0);

interface HelperCallbacks {
  onFrame(type: number, payload: Buffer): void;
  onFailure(error: Error): void;
  onExit(code: number | null, signal: NodeJS.Signals | null, error?: Error): void;
}

interface DuplexCallbacks {
  read(): Promise<void>;
  write(data: Buffer): Promise<void>;
  close(): Promise<void>;
  drain?(): Promise<void>;
  destroyed(): void;
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

let compressedSource: string | undefined;

function helperEnvironment(mode: "listen" | "connect", scope: string): NodeJS.ProcessEnv {
  if (compressedSource === undefined) compressedSource = gzipSync(Buffer.from(WINDOWS_PIPE_HELPER_SOURCE, "utf8")).toString("base64");
  return { ...process.env, [SOURCE_ENV]: compressedSource, [MODE_ENV]: mode, [SCOPE_ENV]: scope };
}

function powershellPath(): string {
  const root = process.env.SystemRoot?.trim() || process.env.windir?.trim() || "C:\\Windows";
  return join(isAbsolute(root) ? root : "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function runtimeScope(): string {
  const override = process.env.DEVICE_MCP_RUNTIME_DIR?.trim();
  if (!override) return "";
  if (!isAbsolute(override)) throw new Error("DEVICE_MCP_RUNTIME_DIR must be an absolute path");
  const resolved = resolve(override).toLowerCase();
  if (Buffer.byteLength(resolved, "utf8") > 16384) throw new Error("DEVICE_MCP_RUNTIME_DIR is too long");
  return resolved;
}

function frame(type: number, payload: Buffer): Buffer {
  const result = Buffer.allocUnsafe(5 + payload.length);
  result.writeUInt8(type, 0);
  result.writeUInt32LE(payload.length, 1);
  payload.copy(result, 5);
  return result;
}

function idFrame(type: number, id: number): Buffer {
  const result = Buffer.allocUnsafe(9);
  result.writeUInt8(type, 0);
  result.writeUInt32LE(4, 1);
  result.writeUInt32LE(id, 5);
  return result;
}

function dataFrame(id: number, data: Buffer): Buffer {
  const result = Buffer.allocUnsafe(9 + data.length);
  result.writeUInt8(DATA, 0);
  result.writeUInt32LE(4 + data.length, 1);
  result.writeUInt32LE(id, 5);
  data.copy(result, 9);
  return result;
}

function parseHelperError(payload: Buffer): Error {
  if (payload.length < 4 || payload.length > MAX_FRAME ||
      !helperErrorCodeSchema.safeParse(payload.readUInt32LE(0)).success) {
    return new Error("Device MCP Windows pipe helper failed");
  }
  const code = payload.readUInt32LE(0);
  const message = payload.subarray(4).toString("utf8").trim();
  if (code === 1) return new DaemonUnavailableError();
  if (code === 2) return new DaemonAlreadyRunningError();
  return new Error(message || "Device MCP Windows pipe helper failed");
}

function helperStartError(code: number | null, signal: NodeJS.Signals | null, error?: Error): Error {
  if (error) {
    if (errorCode(error) === "ENOENT") return new Error("Device MCP requires inbox Windows PowerShell (powershell.exe) for secure named pipe transport", { cause: error });
    return new Error("Device MCP could not start the Windows PowerShell named pipe helper", { cause: error });
  }
  return new Error(`Device MCP Windows PowerShell named pipe helper failed to start (code ${code ?? "none"}, signal ${signal ?? "none"}); ensure inbox Windows PowerShell can compile its embedded helper`);
}

class FrameReader {
  private buffer: Buffer = Buffer.alloc(0);
  private failed = false;
  private readonly onFrame: (type: number, payload: Buffer) => void;
  private readonly onError: (error: Error) => void;

  constructor(onFrame: (type: number, payload: Buffer) => void, onError: (error: Error) => void) {
    this.onFrame = onFrame;
    this.onError = onError;
  }

  push(chunk: Buffer): void {
    if (this.failed) return;
    if (!Buffer.isBuffer(chunk)) return this.fail(new Error("Device MCP Windows pipe helper sent an invalid frame"));
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 5) {
      const type = this.buffer.readUInt8(0);
      const length = this.buffer.readUInt32LE(1);
      if (!helperTypeSchema.safeParse(type).success || length > MAX_FRAME) {
        return this.fail(new Error("Device MCP Windows pipe helper sent an invalid frame"));
      }
      if (this.buffer.length < 5 + length) return;
      const payload = Buffer.from(this.buffer.subarray(5, 5 + length));
      this.buffer = this.buffer.subarray(5 + length);
      try {
        this.onFrame(type, payload);
      } catch (error) {
        return this.fail(toError(error));
      }
      if (this.failed) return;
    }
  }

  private fail(error: Error): void {
    if (this.failed) return;
    this.failed = true;
    this.buffer = Buffer.alloc(0);
    this.onError(error);
  }
}

class HelperProcess {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly callbacks: HelperCallbacks;
  private readonly parser: FrameReader;
  private ended = false;
  private notified = false;
  private spawnError: Error | undefined;

  constructor(mode: "listen" | "connect", scope: string, callbacks: HelperCallbacks) {
    this.callbacks = callbacks;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(powershellPath(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: helperEnvironment(mode, scope),
      });
    } catch (error) {
      throw new Error("Device MCP could not start Windows PowerShell for named pipe transport", { cause: error });
    }
    this.child = child;
    this.parser = new FrameReader((type, payload) => callbacks.onFrame(type, payload), (error) => callbacks.onFailure(error));
    child.stdout.on("data", (chunk: Buffer | string) => this.parser.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    child.stdout.on("error", (error: Error) => callbacks.onFailure(new Error("Device MCP Windows pipe helper output failed", { cause: error })));
    child.stderr.resume();
    child.stderr.on("error", () => {});
    child.stdin.on("error", () => {});
    child.on("error", (error: Error) => {
      if (this.notified) return;
      if (child.pid === undefined) {
        this.spawnError = error;
        this.finish(null, null, error);
      } else callbacks.onFailure(new Error("Device MCP Windows pipe helper process failed", { cause: error }));
    });
    child.once("exit", () => { this.ended = true; });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => this.finish(code, signal));
  }

  write(type: number, payload: Buffer): Promise<void> {
    return this.writeRaw(frame(type, payload));
  }

  writeId(type: number, id: number): Promise<void> {
    return this.writeRaw(idFrame(type, id));
  }

  writeData(id: number, data: Buffer): Promise<void> {
    return this.writeRaw(dataFrame(id, data));
  }

  end(): void {
    try {
      if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) this.child.stdin.end();
    } catch {}
  }

  kill(): void {
    this.end();
    if (this.ended || this.child.killed || this.child.pid === undefined) return;
    try { this.child.kill(); } catch {}
  }

  private writeRaw(payload: Buffer): Promise<void> {
    if (this.ended || this.child.stdin.destroyed || this.child.stdin.writableEnded) return Promise.reject(new Error("Device MCP Windows pipe helper is not running"));
    return new Promise((resolve, reject) => {
      try {
        this.child.stdin.write(payload, (error?: Error | null) => {
          if (error) reject(error);
          else resolve();
        });
      } catch (error) {
        reject(toError(error));
      }
    });
  }

  private finish(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
    if (this.notified) return;
    this.notified = true;
    this.ended = true;
    const failure = error ?? this.spawnError;
    if (failure) this.callbacks.onExit(code, signal, failure);
    else this.callbacks.onExit(code, signal);
  }
}

class PipeDuplex extends Duplex {
  private readPending = false;
  private readEnded = false;
  private remoteEnded = false;
  private readonly callbacks: DuplexCallbacks;

  constructor(callbacks: DuplexCallbacks) {
    super({ allowHalfOpen: true });
    this.callbacks = callbacks;
    this.on("error", () => {});
  }

  get remoteClosed(): boolean {
    return this.remoteEnded;
  }

  _read(_size: number): void {
    if (this.destroyed || this.readEnded || this.readPending) return;
    this.readPending = true;
    this.callbacks.read().catch((error: unknown) => this.destroy(toError(error)));
  }

  _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.destroyed || this.remoteEnded) return callback(new Error("Device MCP named pipe connection is closed"));
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    this.writeChunks(data).then(() => callback(), (error: unknown) => callback(toError(error)));
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.readEnded = true;
    const finish = () => {
      try { this.callbacks.destroyed(); } finally { callback(error); }
    };
    if (this.remoteEnded) return finish();
    this.remoteEnded = true;
    void this.callbacks.close().catch(() => {});
    finish();
  }

  _final(callback: (error?: Error | null) => void): void {
    if (this.remoteEnded || !this.callbacks.drain) return callback();
    this.callbacks.drain().then(() => callback(), (error: unknown) => callback(toError(error)));
  }

  receiveData(data: Buffer): void {
    if (this.destroyed || this.readEnded) return;
    this.readPending = false;
    this.push(data);
  }

  receiveClose(): void {
    if (this.destroyed || this.readEnded) return;
    this.remoteEnded = true;
    this.readEnded = true;
    this.readPending = false;
    this.push(null);
    if (!this.writableEnded) this.end();
  }

  private async writeChunks(data: Buffer): Promise<void> {
    for (let offset = 0; offset < data.length; offset += CHUNK) {
      if (this.destroyed || this.remoteEnded) throw new Error("Device MCP named pipe connection is closed");
      const end = Math.min(offset + CHUNK, data.length);
      await this.callbacks.write(data.subarray(offset, end));
    }
  }
}

export async function connectWindows(signal?: AbortSignal): Promise<Duplex> {
  if (process.platform !== "win32") throw new Error("Windows named pipe transport is only available on Windows");
  signal?.throwIfAborted();
  const scope = runtimeScope();
  return new Promise<Duplex>((resolve, reject) => {
    let settled = false, connection: PipeDuplex | undefined, abort: (() => void) | undefined, helper: HelperProcess | undefined;
    const removeAbort = (): void => {
      if (signal && abort) {
        signal.removeEventListener("abort", abort);
        abort = undefined;
      }
    };
    const fail = (error: Error, terminate: boolean): void => {
      if (settled) {
        if (connection && !connection.destroyed && !connection.remoteClosed) connection.destroy(error);
        return;
      }
      settled = true;
      removeAbort();
      if (helper) {
        if (terminate) helper.kill();
        else helper.end();
      }
      reject(error);
    };
    const protocolError = (): void => {
      const error = new Error("Device MCP Windows pipe helper sent an unexpected frame");
      if (!settled) return fail(error, true);
      if (connection && !connection.destroyed) connection.destroy(error);
      else helper?.kill();
    };
    helper = new HelperProcess("connect", scope, {
      onFrame(type: number, payload: Buffer): void {
        if (type === ERROR) {
          const error = parseHelperError(payload);
          if (!settled) return fail(error, false);
          if (connection && !connection.destroyed) connection.destroy(error);
          return;
        }
        if (type === READY && payload.length === 0) {
          if (settled) return protocolError();
          if (!helper) return protocolError();
          const current = helper;
          settled = true;
          removeAbort();
          const duplex = new PipeDuplex({
            read: () => current.writeId(READ, 0),
            write: (data) => current.writeData(0, data),
            close: () => current.writeId(CLOSE, 0),
            destroyed: () => current.end(),
          });
          connection = duplex;
          resolve(duplex);
          return;
        }
        if (!connection) return protocolError();
        if (type === DATA && payload.length >= 4 && payload.readUInt32LE(0) === 0) return connection.receiveData(Buffer.from(payload.subarray(4)));
        if (type === CLOSE && payload.length === 4 && payload.readUInt32LE(0) === 0) return connection.receiveClose();
        protocolError();
      },
      onFailure(error: Error): void {
        if (!settled) return fail(error, true);
        helper?.kill();
        if (connection && !connection.destroyed) connection.destroy(error);
      },
      onExit(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
        if (!settled) return fail(helperStartError(code, signal, error), false);
        if (connection && !connection.destroyed && !connection.remoteClosed) connection.destroy(helperStartError(code, signal, error));
      },
    });
    if (signal) {
      abort = () => fail(new Error("Device MCP daemon connection was cancelled"), true);
      signal.addEventListener("abort", abort, { once: true });
    }
  });
}

export async function listenWindows(accept: (socket: Duplex) => void): Promise<{ close(): Promise<void>; closed: Promise<void> }> {
  if (process.platform !== "win32") throw new Error("Windows named pipe transport is only available on Windows");
  const scope = runtimeScope();
  return new Promise((resolve, reject) => {
    const connections = new Map<number, PipeDuplex>();
    let ready = false, rejected = false, closing = false, closedSettled = false, helper: HelperProcess | undefined;
    let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveClosed!: () => void, rejectClosed!: (error: Error) => void;
    const closed = new Promise<void>((res, rej) => {
      resolveClosed = res;
      rejectClosed = rej;
    });
    void closed.catch(() => {});
    const settleClosed = (error?: Error): void => {
      if (closedSettled) return;
      closedSettled = true;
      clearTimeout(shutdownTimer);
      if (error) rejectClosed(error);
      else resolveClosed();
    };
    const rejectStart = (error: Error): void => {
      if (ready || rejected) return;
      rejected = true;
      clearTimeout(startTimer);
      helper?.kill();
      reject(error);
    };
    const failSession = (error: Error): void => {
      if (closedSettled) return;
      helper?.kill();
      for (const connection of connections.values()) {
        if (!connection.destroyed) connection.destroy(error);
      }
      settleClosed(error);
    };
    const addConnection = (id: number): PipeDuplex => {
      const current = helper;
      if (!current) throw new Error("Device MCP Windows pipe helper is not running");
      const connection = new PipeDuplex({
        read: () => current.writeId(READ, id),
        write: (data) => current.writeData(id, data),
        close: () => current.writeId(CLOSE, id),
        drain: () => current.writeId(DRAIN, id),
        destroyed: () => { connections.delete(id); },
      });
      connections.set(id, connection);
      return connection;
    };
    helper = new HelperProcess("listen", scope, {
      onFrame(type: number, payload: Buffer): void {
        if (type === ERROR) {
          const error = parseHelperError(payload);
          if (!ready) rejectStart(error);
          else failSession(error);
          return;
        }
        if (type === READY && payload.length === 0) {
          if (ready) return failSession(new Error("Device MCP Windows pipe helper sent an unexpected frame"));
          if (rejected || !helper) return;
          const current = helper;
          ready = true;
          clearTimeout(startTimer);
          resolve({
            closed,
            async close(): Promise<void> {
              if (closing) return closed;
              closing = true;
              shutdownTimer = setTimeout(() => current.kill(), 5000);
              void current.write(SHUTDOWN, EMPTY).catch(() => current.kill());
              return closed;
            },
          });
          return;
        }
        if (!ready) return rejectStart(new Error("Device MCP Windows pipe helper sent an unexpected frame"));
        if (type === OPEN && payload.length === 4) {
          const id = payload.readUInt32LE(0);
          if (id === 0 || closing || connections.size >= MAX_CLIENTS || connections.has(id)) {
            void helper?.writeId(CLOSE, id).catch(() => {});
            return;
          }
          const connection = addConnection(id);
          try { accept(connection); } catch { connection.destroy(); }
          return;
        }
        if (type === DATA && payload.length >= 4) {
          const connection = connections.get(payload.readUInt32LE(0));
          if (connection) connection.receiveData(Buffer.from(payload.subarray(4)));
          return;
        }
        if (type === CLOSE && payload.length === 4) {
          const connection = connections.get(payload.readUInt32LE(0));
          if (connection) connection.receiveClose();
          return;
        }
        failSession(new Error("Device MCP Windows pipe helper sent an unexpected frame"));
      },
      onFailure(error: Error): void {
        if (!ready) rejectStart(error);
        else failSession(error);
      },
      onExit(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
        if (!ready) return rejectStart(helperStartError(code, signal, error));
        if (closedSettled) return;
        if (closing && code === 0 && !signal && !error) {
          for (const connection of connections.values()) {
            if (!connection.destroyed) connection.receiveClose();
          }
          return settleClosed();
        }
        failSession(helperStartError(code, signal, error));
      },
    });
    startTimer = setTimeout(() => rejectStart(new Error("Windows named pipe helper did not become ready")), 30_000);
  });
}
