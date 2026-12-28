import { randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";

export interface DaemonStatus {
  running: boolean; registered: boolean; connected: boolean;
  gatewayUrl: string | null; deviceId: string | null; name: string | null;
}
export interface DaemonLog { sequence: number; timestamp: string; event: string }
export interface ConnectOptions { gatewayUrl?: string; name?: string }
export interface AuthorizationDetails { verificationUrl: string; userCode: string }
export interface DaemonMethods {
  status: { params: undefined; result: DaemonStatus };
  logs: { params: { after?: number }; result: DaemonLog[] };
  connect: { params: ConnectOptions; result: { status: DaemonStatus; firstSetup: boolean } };
  disconnect: { params: undefined; result: DaemonStatus };
  logout: { params: undefined; result: { status: DaemonStatus; revokeConfirmed: boolean } };
  stop: { params: undefined; result: null };
}
export type DaemonHandlers = {
  [M in keyof DaemonMethods]: (
    params: DaemonMethods[M]["params"],
    context: { signal: AbortSignal; authorize: (details: AuthorizationDetails) => void },
  ) => DaemonMethods[M]["result"] | Promise<DaemonMethods[M]["result"]>;
};

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_ID_LENGTH = 128;
const SERVER_IDLE_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const CONNECT_INITIAL_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 15 * 60 * 1000;
const WRITE_TIMEOUT_MS = 30_000;
const METHODS = ["status", "logs", "connect", "disconnect", "logout", "stop"] as const;
const encoder = new TextEncoder();

export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    if (!Number.isSafeInteger(code)) throw new TypeError("RpcError code must be a safe integer");
    if (typeof message !== "string" || !message || message.length > MAX_FRAME_BYTES) {
      throw new TypeError("RpcError message must be a non-empty string");
    }
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}
const err = (code: number, message: string) => () => new RpcError(code, message);
const parseErr = err(-32700, "Parse error");
const invalidReq = err(-32600, "Invalid request");
const methodErr = err(-32601, "Method not found");
const invalidParams = err(-32602, "Invalid params");
const internalErr = err(-32603, "Internal error");
const timeoutErr = err(-32000, "Request timed out");
const abortedErr = err(-32001, "Request aborted");
const connClosedErr = err(-32002, "Connection closed");
const invalidResp = err(-32003, "Invalid response");

class InvalidPayload extends Error {}
const fail = (): never => { throw new InvalidPayload(); };
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : fail();
const hasExact = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const shape = (v: unknown, keys: readonly string[], partial = false): Record<string, unknown> => {
  const o = rec(v);
  const names = Object.keys(o);
  const ok = names.every((k) => keys.includes(k)) && (partial || names.length === keys.length);
  return ok ? o : fail();
};
const exact = (v: unknown, keys: readonly string[]): Record<string, unknown> => shape(v, keys);
const allowed = (v: unknown, keys: readonly string[]): Record<string, unknown> => shape(v, keys, true);
const str = (v: unknown, min = 0, max = 2048): string =>
  typeof v === "string" && v.length >= min && v.length <= max ? v : fail();
const bool = (v: unknown): boolean => (typeof v === "boolean" ? v : fail());
const uint = (v: unknown): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : fail();
const int = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) ? v : fail());
const rid = (v: unknown): string | number => {
  if (typeof v === "string") return v.length > 0 && v.length <= MAX_ID_LENGTH ? v : fail();
  return int(v);
};
const nstr = (v: unknown): string | null => (v === null ? null : str(v));
const isMethod = (v: unknown): v is keyof DaemonMethods =>
  typeof v === "string" && (METHODS as readonly string[]).includes(v);

function statusVal(v: unknown): DaemonStatus {
  const o = exact(v, ["running", "registered", "connected", "gatewayUrl", "deviceId", "name"]);
  return {
    running: bool(o.running), registered: bool(o.registered), connected: bool(o.connected),
    gatewayUrl: nstr(o.gatewayUrl), deviceId: nstr(o.deviceId), name: nstr(o.name),
  };
}
function logVal(v: unknown): DaemonLog {
  const o = exact(v, ["sequence", "timestamp", "event"]);
  return { sequence: uint(o.sequence), timestamp: str(o.timestamp, 1, 64), event: str(o.event, 1, 128) };
}
function authVal(v: unknown): AuthorizationDetails {
  const o = exact(v, ["verificationUrl", "userCode"]);
  const verificationUrl = str(o.verificationUrl, 1);
  const userCode = str(o.userCode, 1, 64);
  const url = new URL(verificationUrl);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      /[\s\\\u0000-\u001f\u007f-\u009f]/.test(verificationUrl) || !/^[A-Za-z0-9-]+$/.test(userCode)) fail();
  return { verificationUrl, userCode };
}
function paramsVal(method: keyof DaemonMethods, has: boolean, v: unknown): unknown {
  if (method === "logs") {
    if (!has) return fail();
    const o = allowed(v, ["after"]);
    return Object.hasOwn(o, "after") ? { after: uint(o.after) } : {};
  }
  if (method === "connect") {
    if (!has) return fail();
    const o = allowed(v, ["gatewayUrl", "name"]);
    const out: ConnectOptions = {};
    if (Object.hasOwn(o, "gatewayUrl")) out.gatewayUrl = str(o.gatewayUrl);
    if (Object.hasOwn(o, "name")) out.name = str(o.name, 0, 512);
    return out;
  }
  return has ? fail() : undefined;
}
function resultVal(method: keyof DaemonMethods, v: unknown): unknown {
  if (method === "status" || method === "disconnect") return statusVal(v);
  if (method === "logs") return Array.isArray(v) && v.length <= 200 ? v.map(logVal) : fail();
  if (method === "connect") {
    const o = exact(v, ["status", "firstSetup"]);
    return { status: statusVal(o.status), firstSetup: bool(o.firstSetup) };
  }
  if (method === "logout") {
    const o = exact(v, ["status", "revokeConfirmed"]);
    return { status: statusVal(o.status), revokeConfirmed: bool(o.revokeConfirmed) };
  }
  return v === null ? null : fail();
}

type Request = { id: string | number; method: keyof DaemonMethods; params: unknown };
function parseRequest(v: unknown): Request | { id: string | number | null; error: RpcError } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { id: null, error: invalidReq() };
  const o = v as Record<string, unknown>;
  let id: string | number | null = null;
  if (Object.hasOwn(o, "id")) {
    try { id = rid(o.id); } catch { id = null; }
  }
  if (!Object.keys(o).every((k) => ["jsonrpc", "id", "method", "params"].includes(k))) {
    return { id, error: invalidReq() };
  }
  if (o.jsonrpc !== "2.0" || id === null || typeof o.method !== "string" || !o.method) {
    return { id, error: invalidReq() };
  }
  if (!isMethod(o.method)) return { id, error: methodErr() };
  try {
    return { id, method: o.method, params: paramsVal(o.method, Object.hasOwn(o, "params"), o.params) };
  } catch {
    return { id, error: invalidParams() };
  }
}
const publicError = (e: unknown): RpcError =>
  e instanceof RpcError && Number.isSafeInteger(e.code) && typeof e.message === "string" &&
   e.message.length > 0 && e.message.length <= 2048
    ? new RpcError(e.code, e.message) : internalErr();

function encode(value: unknown): Uint8Array {
  let text: string;
  try { text = JSON.stringify(value); } catch { throw internalErr(); }
  if (typeof text !== "string") throw internalErr();
  const content = encoder.encode(text);
  if (content.length > MAX_FRAME_BYTES) throw internalErr();
  const frame = new Uint8Array(content.length + 1);
  frame.set(content);
  frame[content.length] = 10;
  return frame;
}
const bytesOf = (c: unknown): number =>
  typeof c === "string" ? Buffer.byteLength(c) : c instanceof Uint8Array ? c.byteLength : 0;
const destroySafely = (d: Duplex): void => {
  if (d.destroyed) return;
  try { d.destroy(); } catch {}
};
const endGracefully = (d: Duplex): void => {
  if (!d.writable || d.destroyed || d.writableEnded) return;
  try { d.end(); } catch {}
};
const duplexOp = (d: Duplex, bytes: Uint8Array | null): Promise<boolean> =>
  new Promise((resolve) => {
    if (!d.writable || d.destroyed || d.writableEnded) return resolve(false);
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fail = (): void => finish(false);
    const onFinish = (): void => finish(true);
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      d.off("error", fail).off("close", fail).off("finish", onFinish);
      resolve(ok);
    };
    d.once("error", fail).once("close", fail);
    if (bytes === null) d.once("finish", onFinish);
    timer = setTimeout(() => {
      destroySafely(d);
      finish(false);
    }, WRITE_TIMEOUT_MS);
    timer.unref?.();
    try {
      if (bytes === null) d.end(() => finish(true));
      else d.write(bytes, (e?: Error | null) => finish(!e));
    } catch {
      finish(false);
    }
  });

class LineBuffer {
  private buf = new Uint8Array(0);
  private len = 0;
  private stopped = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  stop(): void {
    this.stopped = true;
    this.buf = new Uint8Array(0);
    this.len = 0;
  }

  push(chunk: unknown, onLine: (text: string) => boolean | void): "parse" | "too-large" | null {
    if (this.stopped) return null;
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk instanceof Uint8Array ? chunk : null;
    if (!bytes) {
      this.stop();
      return "parse";
    }
    for (let offset = 0; offset < bytes.length; ) {
      const nl = bytes.indexOf(10, offset);
      const end = nl === -1 ? bytes.length : nl;
      const take = end - offset;
      if (this.len + take > MAX_FRAME_BYTES) {
        this.stop();
        return "too-large";
      }
      if (this.len + take > this.buf.length) {
        const larger = new Uint8Array(Math.min(MAX_FRAME_BYTES, Math.max(4096, this.buf.length * 2, this.len + take)));
        larger.set(this.buf.subarray(0, this.len));
        this.buf = larger;
      }
      this.buf.set(bytes.subarray(offset, end), this.len);
      this.len += take;
      if (nl === -1) return null;
      let text: string;
      try { text = this.decoder.decode(this.buf.subarray(0, this.len)); }
      catch { this.stop(); return "parse"; }
      this.len = 0;
      if (onLine(text) === false) {
        this.stop();
        return null;
      }
      offset = nl + 1;
    }
    return null;
  }
}

export function serveConnection(duplex: Duplex, handlers: DaemonHandlers): void {
  void serve(duplex, handlers).catch(() => destroySafely(duplex));
}
type FrameResult = { ok: true; text: string } | { ok: false; error: RpcError; canRespond: boolean };

async function serve(duplex: Duplex, handlers: DaemonHandlers): Promise<void> {
  const controller = new AbortController();
  const lines = new LineBuffer();
  let closed = false;
  let frameSettled = false;
  let answered = false;
  let authSent = false;
  let extra = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let endAbort: ReturnType<typeof setTimeout> | null = null;
  let lastWrite: Promise<void> = Promise.resolve();
  let resolveFrame!: (result: FrameResult) => void;
  const frame = new Promise<FrameResult>((resolve) => { resolveFrame = resolve; });
  const clearEndAbort = (): void => {
    if (endAbort === null) return;
    clearTimeout(endAbort);
    endAbort = null;
  };
  const settleFrame = (result: FrameResult): void => {
    if (frameSettled) return;
    frameSettled = true;
    lines.stop();
    if (idle !== null) clearTimeout(idle);
    idle = null;
    resolveFrame(result);
  };
  const abortHandler = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  const onClose = (): void => {
    closed = true;
    if (idle !== null) clearTimeout(idle);
    clearEndAbort();
    settleFrame({ ok: false, error: connClosedErr(), canRespond: false });
    abortHandler();
  };
  const onEnd = (): void => {
    if (!frameSettled) return settleFrame({ ok: false, error: invalidReq(), canRespond: true });
    if (closed || answered || endAbort !== null) return;
    endAbort = setTimeout(() => {
      endAbort = null;
      if (!closed && !answered && !controller.signal.aborted) controller.abort();
    }, 0);
  };
  const onData = (chunk: unknown): void => {
    if (frameSettled) {
      extra += bytesOf(chunk);
      if (extra > MAX_FRAME_BYTES) destroySafely(duplex);
      return;
    }
    const failure = lines.push(chunk, (text) => {
      settleFrame({ ok: true, text });
      return false;
    });
    if (failure) {
      settleFrame({ ok: false, error: failure === "parse" ? parseErr() : invalidReq(), canRespond: true });
    }
  };
  duplex.on("data", onData).on("end", onEnd).on("close", onClose).on("error", onClose);
  idle = setTimeout(() => settleFrame({ ok: false, error: timeoutErr(), canRespond: true }), SERVER_IDLE_TIMEOUT_MS);

  const queue = (bytes: Uint8Array): Promise<boolean> => {
    const next = lastWrite.then(() => duplexOp(duplex, bytes));
    lastWrite = next.then(() => {}, () => {});
    return next;
  };
  const send = async (id: string | number | null, body: { result: unknown } | { error: RpcError }): Promise<void> => {
    if (closed || answered) return;
    answered = true;
    clearEndAbort();
    let bytes: Uint8Array;
    try {
      bytes = "error" in body
        ? encode({ jsonrpc: "2.0", id, error: { code: body.error.code, message: body.error.message } })
        : encode({ jsonrpc: "2.0", id, result: body.result });
    } catch {
      try { bytes = encode({ jsonrpc: "2.0", id, error: { code: -32603, message: "Internal error" } }); }
      catch { return destroySafely(duplex); }
    }
    try {
      if (!(await queue(bytes))) return destroySafely(duplex);
    } catch {
      return destroySafely(duplex);
    }
    await duplexOp(duplex, null);
  };
  const first = await frame;
  if (!first.ok) {
    if (first.canRespond) await send(null, { error: first.error });
    return;
  }
  let json: unknown;
  try { json = JSON.parse(first.text); } catch { return await send(null, { error: parseErr() }); }
  const request = parseRequest(json);
  if ("error" in request) return await send(request.id, { error: request.error });
  const handler = (handlers as Record<string, unknown>)[request.method];
  if (typeof handler !== "function") return await send(request.id, { error: internalErr() });
  const authorize = (details: AuthorizationDetails): void => {
    if (request.method !== "connect" || closed || answered || authSent || controller.signal.aborted) return;
    let clean: AuthorizationDetails;
    try { clean = authVal(details); } catch { throw internalErr(); }
    let bytes: Uint8Array;
    try {
      bytes = encode({
        jsonrpc: "2.0", method: "authorization",
        params: { requestId: request.id, verificationUrl: clean.verificationUrl, userCode: clean.userCode },
      });
    } catch {
      throw internalErr();
    }
    authSent = true;
    void queue(bytes).then((ok) => {
      if (!ok && !controller.signal.aborted) controller.abort();
    });
  };
  let output: unknown;
  try {
    const deadline = AbortSignal.timeout(request.method === "connect" ? CONNECT_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, deadline]);
    const cancelled = Promise.withResolvers<never>();
    const onAbort = () => cancelled.reject(deadline.aborted ? timeoutErr() : abortedErr());
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      output = await Promise.race([
        (handler as (params: unknown, context: { signal: AbortSignal; authorize: typeof authorize }) => unknown)(
          request.params, { signal, authorize },
        ),
        cancelled.promise,
      ]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    if (closed || controller.signal.aborted) return;
    return await send(request.id, { error: publicError(error) });
  }
  if (closed || controller.signal.aborted) return;
  let result: unknown;
  try { result = resultVal(request.method, output); } catch { return await send(request.id, { error: internalErr() }); }
  await send(request.id, { result });
}

export function requestOverConnection<M extends keyof DaemonMethods>(
  duplex: Duplex,
  method: M,
  params: DaemonMethods[M]["params"],
  options?: { signal?: AbortSignal; onAuthorization?: (details: AuthorizationDetails) => void },
): Promise<DaemonMethods[M]["result"]> {
  return new Promise<DaemonMethods[M]["result"]>((resolve, reject) => {
    if (!isMethod(method)) {
      destroySafely(duplex);
      return reject(methodErr());
    }
    let normalized: unknown;
    try { normalized = paramsVal(method, params !== undefined, params); }
    catch {
      destroySafely(duplex);
      return reject(invalidParams());
    }
    const requestId = randomUUID();
    const lines = new LineBuffer();
    let done = false;
    let authReceived = false;
    let extra = 0;
    let overall: ReturnType<typeof setTimeout> | null = null;
    let initial: ReturnType<typeof setTimeout> | null = null;
    const external = options?.signal;
    const clearTimers = (): void => {
      if (overall !== null) clearTimeout(overall);
      if (initial !== null) clearTimeout(initial);
      overall = null;
      initial = null;
    };
    const clearExternal = (): void => {
      if (external) external.removeEventListener("abort", onAbort);
    };
    const failWith = (error: RpcError, destroy: boolean): void => {
      if (done) return;
      done = true;
      lines.stop();
      clearTimers();
      clearExternal();
      if (destroy) destroySafely(duplex);
      reject(error);
    };
    const onAbort = (): void => failWith(abortedErr(), true);
    const finish = (action: () => void): void => {
      if (done) return;
      done = true;
      lines.stop();
      clearTimers();
      clearExternal();
      endGracefully(duplex);
      action();
    };
    const handleFrame = (text: string): boolean => {
      let value: unknown;
      try { value = JSON.parse(text); } catch {
        failWith(invalidResp(), true);
        return false;
      }
      try {
        const o = rec(value);
        if (Object.hasOwn(o, "method")) {
          const n = exact(o, ["jsonrpc", "method", "params"]);
          if (method !== "connect" || n.jsonrpc !== "2.0" || n.method !== "authorization") return fail();
          const p = exact(n.params, ["requestId", "verificationUrl", "userCode"]);
          if (rid(p.requestId) !== requestId || authReceived) return fail();
          const details = authVal({ verificationUrl: p.verificationUrl, userCode: p.userCode });
          authReceived = true;
          if (initial !== null) clearTimeout(initial);
          initial = null;
          options?.onAuthorization?.(details);
          return true;
        }
        const hasResult = Object.hasOwn(o, "result");
        if (hasResult === Object.hasOwn(o, "error")) return fail();
        if (hasResult) {
          if (!hasExact(o, ["jsonrpc", "id", "result"]) || o.jsonrpc !== "2.0" || rid(o.id) !== requestId) {
            return fail();
          }
          const result = resultVal(method, o.result);
          finish(() => resolve(result as DaemonMethods[M]["result"]));
          return false;
        }
        if (!hasExact(o, ["jsonrpc", "id", "error"]) || o.jsonrpc !== "2.0") return fail();
        if (rid(o.id) !== requestId) return fail();
        const e = exact(o.error, ["code", "message"]);
        finish(() => reject(new RpcError(int(e.code), str(e.message, 1))));
        return false;
      } catch {
        failWith(invalidResp(), true);
        return false;
      }
    };
    const onData = (chunk: unknown): void => {
      if (done) {
        extra += bytesOf(chunk);
        if (extra > MAX_FRAME_BYTES) destroySafely(duplex);
        return;
      }
      if (lines.push(chunk, handleFrame)) failWith(invalidResp(), true);
    };
    const onEnd = (): void => failWith(connClosedErr(), true);
    const onClose = (): void => failWith(connClosedErr(), false);
    const onError = (): void => failWith(connClosedErr(), true);
    if (external?.aborted) {
      failWith(abortedErr(), true);
      return;
    }
    let requestFrame: Uint8Array;
    try {
      const request: Record<string, unknown> = { jsonrpc: "2.0", id: requestId, method };
      if (normalized !== undefined) request.params = normalized;
      requestFrame = encode(request);
    } catch {
      destroySafely(duplex);
      return reject(invalidParams());
    }
    duplex.on("data", onData).on("end", onEnd).on("close", onClose).on("error", onError);
    external?.addEventListener("abort", onAbort, { once: true });
    overall = setTimeout(
      () => failWith(timeoutErr(), true),
      method === "connect" ? CONNECT_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS,
    );
    if (method === "connect") {
      initial = setTimeout(() => failWith(timeoutErr(), true), CONNECT_INITIAL_TIMEOUT_MS);
    }
    const pendingWrite = duplexOp(duplex, requestFrame);
    pendingWrite.then(
      (ok) => { if (!ok && !done) failWith(connClosedErr(), true); },
      () => { if (!done) failWith(connClosedErr(), true); },
    );
  });
}
