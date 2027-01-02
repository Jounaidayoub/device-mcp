import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { RpcError, type AuthorizationDetails, type ConnectOptions, type DaemonHandlers, type DaemonLog, type DaemonStatus } from "@device-mcp/client";
import { DeviceAuthRejectedError } from "@device-mcp/core";
import { connectDevice, createDeviceHost, createFileHistory, createHostActivity, hostActivityLevelSchema, startMcpCatalog, startSkillCatalog, type DeviceConnectionHandle, type DeviceHost, type McpCatalog, type SkillCatalog } from "@device-mcp/host";
import { assertVerificationUrl, DEFAULT_CLIENT_ID, pollForSessionToken, requestDeviceCode, signOut } from "./auth.js";
import {
  defaultGatewayUrl, deviceRuntimeConfigFromEnv, isRegisteredCredential, mcpConfigPath, normalizeGatewayUrl,
  readCredentialFile, readDaemonState, readMcpServers, skillsDir, writeCredential, writeDaemonState,
  type DaemonState, type DeviceRuntimeConfig, type StoredCredential,
} from "./config.js";
import { registerDevice, revokeSelf, type RegisteredDevice } from "./register.js";

type RegisteredCredential = StoredCredential & { deviceId: string; deviceToken: string };
type Availability = "open" | "fatal" | "closed";

interface Connection {
  key: string;
  gatewayUrl: string;
  controller: AbortController;
  started: Promise<void>;
  available: PromiseWithResolvers<Availability>;
  connected: boolean;
  closed: boolean;
  fatal: Error | null;
  host: DeviceHost | null;
  catalog: McpCatalog | null;
  skillCatalog: SkillCatalog | null;
  handle: DeviceConnectionHandle | null;
  release: Promise<void> | null;
  cleanup: Promise<void> | null;
}

interface HandlerContext {
  signal: AbortSignal;
  authorize: (details: AuthorizationDetails) => void;
}

interface Listener { close(): Promise<void>; closed: Promise<void>; }

export interface RunDaemonOptions {
  onEvent?: (event: DaemonLog) => void;
  resume?: boolean;
  onReady?: () => void;
  signal?: AbortSignal;
}

const MAX_LOGS = 200;
const CONNECT_WAIT_MS = 5000;
const CLEANUP_CALL_TIMEOUT_MS = 3000;
const ABORTED = -32001;
const INVALID_PARAMS = -32602;
const activityLogLevel = z.string().trim().toLowerCase()
  .pipe(hostActivityLevelSchema).catch("info").default("info");
const activityFlag = z.string().trim()
  .pipe(z.stringbool({ truthy: ["true", "1"], falsy: ["false", "0"] }))
  .catch(false).default(false);

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function safeError(error: unknown): Error {
  return error instanceof Error ? error : new Error("connection failed");
}

function credentialKey(credential: RegisteredCredential): string {
  return `${credential.gatewayUrl}\u0000${credential.deviceId}\u0000${credential.deviceToken}`;
}

export class DaemonService {
  private credential: StoredCredential | null = null;
  private state: DaemonState = { desiredConnected: true, setupSeen: false };
  private stateExists = false;
  private hadSessionToken = false;
  private logs: DaemonLog[] = [];
  private nextSequence = 1;
  private readonly runtime: DeviceRuntimeConfig;
  private readonly onEvent: ((event: DaemonLog) => void) | undefined;
  private connection: Connection | null = null;
  private enrollment: AbortController | null = null;
  private connectGeneration = new AbortController();
  private listener: Listener | null = null;
  private stopping = false;
  private shutdownPromise: Promise<void> | null = null;
  private stopScheduled = false;
  private queue: Promise<void> = Promise.resolve();
  private cleanupChain: Promise<void> = Promise.resolve();
  private shutdownController = new AbortController();
  private signalCleanup: (() => void) | null = null;
  private readonly ready = Promise.withResolvers<void>();
  private readonly done = Promise.withResolvers<void>();

  constructor(runtime: DeviceRuntimeConfig, onEvent?: (event: DaemonLog) => void) {
    this.runtime = runtime;
    this.onEvent = onEvent;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  private emit(event: string, at = Date.now()): void {
    const log: DaemonLog = { sequence: this.nextSequence++, timestamp: new Date(at).toISOString(), event };
    this.logs.push(log);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    try {
      this.onEvent?.({ ...log });
    } catch {}
  }

  private async waitReady(context: HandlerContext): Promise<void> {
    await this.ready.promise;
    if (context.signal.aborted) throw new RpcError(ABORTED, "Request aborted");
  }

  private abortEnrollment(): void {
    this.connectGeneration.abort();
    this.connectGeneration = new AbortController();
    this.enrollment?.abort();
  }

  private trackCleanup(task: Promise<void>): Promise<void> {
    const chained = this.cleanupChain.then(() => task, () => task);
    this.cleanupChain = chained.then(() => {}, () => {});
    return task;
  }

  installSignalHandlers(): () => void {
    const onStop = (): void => void this.shutdown();
    const onHup = process.platform === "win32" ? onStop : () => this.reloadCatalog();
    process.on("SIGINT", onStop);
    process.on("SIGTERM", onStop);
    process.on("SIGHUP", onHup);
    this.signalCleanup = () => {
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
      process.off("SIGHUP", onHup);
      this.signalCleanup = null;
    };
    return this.signalCleanup;
  }

  removeSignalHandlers(): void {
    this.signalCleanup?.();
  }

  private reloadCatalog(): void {
    const catalog = this.connection?.catalog;
    const skillCatalog = this.connection?.skillCatalog;
    if (this.stopping || (!catalog && !skillCatalog)) return;
    if (catalog) {
      void catalog.reload().then(
        (ok) => { if (!this.stopping) this.emit(ok ? "mcp-reloaded" : "mcp-config-error"); },
        () => { if (!this.stopping) this.emit("mcp-config-error"); },
      );
    }
    if (skillCatalog) {
      void skillCatalog.reload().then(
        (result) => { if (!this.stopping) this.emit(result.ok ? "skills-reloaded" : "skills-error"); },
        () => { if (!this.stopping) this.emit("skills-error"); },
      );
    }
  }

  async load(): Promise<void> {
    const credentialFile = await readCredentialFile();
    this.hadSessionToken = credentialFile.hadSessionToken;
    this.credential = credentialFile.credential;
    const stateFile = await readDaemonState();
    this.state = stateFile.state;
    this.stateExists = stateFile.exists;
  }

  attach(listener: Listener): void {
    this.listener = listener;
  }

  isStopping(): boolean {
    return this.stopping;
  }

  async activate(): Promise<void> {
    await this.serial(async () => {
      if (this.stopping) return;
      if (this.hadSessionToken) {
        if (this.credential) await writeCredential(this.credential);
        this.hadSessionToken = false;
      }
      if (isRegisteredCredential(this.credential) && !this.stateExists) {
        this.state = { ...this.state, setupSeen: true };
        await writeDaemonState(this.state);
        this.stateExists = true;
      }
    });
    if (!this.stopping) this.emit("started");
    this.ready.resolve();
  }

  waitUntilStopped(): Promise<void> {
    return this.done.promise;
  }

  resumeIfNeeded(): void {
    if (this.stopping || !this.state.desiredConnected) return;
    const credential = this.credential;
    if (!isRegisteredCredential(credential)) return;
    void this.openDesiredConnection(credential).catch(() => {
      if (!this.stopping) this.emit("connection-failed");
    });
  }

  private status(): DaemonStatus {
    return {
      running: !this.stopping,
      registered: isRegisteredCredential(this.credential),
      connected: this.connection?.connected === true,
      gatewayUrl: this.credential?.gatewayUrl ?? null,
      deviceId: this.credential?.deviceId ?? null,
      name: this.credential?.deviceName ?? null,
    };
  }

  private getLogs(params: { after?: number } | undefined): DaemonLog[] {
    const after = params?.after;
    if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) {
      throw new RpcError(INVALID_PARAMS, "Invalid params");
    }
    return this.logs
      .filter((entry) => after === undefined || entry.sequence > after)
      .map(({ sequence, timestamp, event }) => ({ sequence, timestamp, event }));
  }

  private fatalRpcError(error: Error | null): RpcError {
    return error instanceof DeviceAuthRejectedError
      ? new RpcError(401, "Device credential revoked")
      : new RpcError(502, "Device connection failed");
  }

  private releaseResources(conn: Connection): Promise<void> {
    const host = conn.host;
    const catalog = conn.catalog;
    const skillCatalog = conn.skillCatalog;
    if (!host && !catalog && !skillCatalog) return conn.release ?? Promise.resolve();
    conn.host = null;
    conn.catalog = null;
    conn.skillCatalog = null;
    conn.release = Promise.resolve().then(async () => {
      if (host?.close) {
        await host.close();
        return;
      }
      await Promise.all([catalog?.close(), skillCatalog?.close()]);
    }).catch(() => {
      this.emit("mcp-shutdown-error");
    });
    return conn.release;
  }

  private closeConnection(conn: Connection): Promise<void> {
    if (conn.cleanup) return conn.cleanup;
    const task = (async () => {
      await conn.started.catch(() => {});
      await this.releaseResources(conn);
    })();
    conn.cleanup = task;
    this.trackCleanup(task);
    return task;
  }

  private detachConnection(conn: Connection, outcome: Availability | null): void {
    if (this.connection === conn) this.connection = null;
    conn.closed = true;
    conn.connected = false;
    conn.controller.abort();
    conn.handle?.close();
    conn.handle = null;
    if (outcome !== null) conn.available.resolve(outcome);
  }

  private detachActiveConnection(): Connection | null {
    const conn = this.connection;
    if (!conn) return null;
    this.detachConnection(conn, "closed");
    return conn;
  }

  private stale(conn: Connection): boolean {
    return conn.closed || conn.controller.signal.aborted || this.stopping || this.connection !== conn;
  }

  private async initConnection(conn: Connection, credential: RegisteredCredential): Promise<void> {
    try {
      const historyPath = process.env.DEVICE_MCP_ACTIVITY_HISTORY_PATH?.trim();
      const activity = createHostActivity({
        level: activityLogLevel.parse(process.env.DEVICE_MCP_ACTIVITY_LOG_LEVEL),
        history: historyPath ? createFileHistory(historyPath) : undefined,
        secrets: [credential.deviceToken],
        capture: {
          arguments: activityFlag.parse(process.env.DEVICE_MCP_ACTIVITY_CAPTURE_ARGUMENTS),
          output: activityFlag.parse(process.env.DEVICE_MCP_ACTIVITY_CAPTURE_OUTPUT),
          errors: activityFlag.parse(process.env.DEVICE_MCP_ACTIVITY_CAPTURE_ERRORS),
        },
        diagnostic: ({ type, at, outcome }) => this.emit(outcome ? `${type}: ${outcome}` : type, at),
      });
      const catalog = await startMcpCatalog({
        readConfig: readMcpServers, configPath: mcpConfigPath(), stderr: "ignore",
        signal: conn.controller.signal,
        activity,
      });
      conn.catalog = catalog;
      if (this.stale(conn)) return void (await this.releaseResources(conn));
      const skillCatalog = await startSkillCatalog({
        dir: skillsDir(),
        signal: conn.controller.signal,
        activity,
      });
      conn.skillCatalog = skillCatalog;
      if (this.stale(conn)) return void (await this.releaseResources(conn));
      const host = createDeviceHost({
        id: credential.deviceId, name: credential.deviceName ?? hostname(), cwd: this.runtime.cwd,
        mcpCatalog: catalog, skillCatalog, maxInlineOutputBytes: this.runtime.maxInlineOutputBytes, activity,
        ...(this.runtime.spillDir !== undefined ? { spillDir: this.runtime.spillDir } : {}),
      });
      conn.host = host;
      if (this.stale(conn)) return void (await this.releaseResources(conn));
      conn.handle = connectDevice({
        gatewayUrl: credential.gatewayUrl, deviceId: credential.deviceId,
        token: credential.deviceToken, host, activity,
        onFatal: (error) => this.handleFatal(conn, error),
        onOpen: () => this.handleOpen(conn),
        onDisconnected: () => this.handleDisconnected(conn),
        pingIntervalMs: this.runtime.pingIntervalMs, pongTimeoutMs: this.runtime.pongTimeoutMs,
      });
      if (this.stale(conn)) {
        this.detachConnection(conn, "closed");
        await this.releaseResources(conn);
      }
    } catch (error) {
      if (!conn.closed && this.connection === conn && !this.stopping) this.handleFatal(conn, safeError(error));
      else await this.releaseResources(conn);
    }
  }

  private ensureConnection(credential: RegisteredCredential): Connection {
    const key = credentialKey(credential);
    if (this.connection && !this.connection.closed && this.connection.key === key) return this.connection;
    if (this.connection) {
      const old = this.connection;
      this.detachConnection(old, "closed");
      void this.closeConnection(old);
    }
    const conn: Connection = {
      key, gatewayUrl: credential.gatewayUrl, controller: new AbortController(), started: Promise.resolve(),
      available: Promise.withResolvers<Availability>(), connected: false, closed: false, fatal: null,
      host: null, catalog: null, skillCatalog: null, handle: null, release: null, cleanup: null,
    };
    this.connection = conn;
    conn.started = this.initConnection(conn, credential);
    return conn;
  }

  private async openDesiredConnection(credential: RegisteredCredential): Promise<Connection | null> {
    await this.cleanupChain;
    if (this.stopping || !this.state.desiredConnected) return null;
    const current = this.credential;
    if (!isRegisteredCredential(current) || credentialKey(current) !== credentialKey(credential)) return null;
    return this.ensureConnection(current);
  }

  private handleOpen(conn: Connection): void {
    if (this.connection !== conn || conn.closed || this.stopping || conn.connected) return;
    conn.connected = true;
    this.emit("connected");
    conn.available.resolve("open");
  }

  private handleDisconnected(conn: Connection): void {
    if (this.connection !== conn || conn.closed) return;
    const wasConnected = conn.connected;
    conn.connected = false;
    if (wasConnected && !this.stopping) this.emit("disconnected");
  }

  private handleFatal(conn: Connection, error: Error): void {
    if (conn.closed || this.connection !== conn) return;
    conn.fatal = error;
    this.detachConnection(conn, null);
    const authRejected = error instanceof DeviceAuthRejectedError;
    const task = (async () => {
      await this.serial(async () => {
        if (authRejected) {
          const gatewayUrl = this.credential?.gatewayUrl ?? conn.gatewayUrl;
          this.credential = { gatewayUrl };
          await writeCredential(this.credential).catch(() => this.emit("persistence-error"));
        }
        this.state = { ...this.state, desiredConnected: false };
        await writeDaemonState(this.state)
          .then(() => { this.stateExists = true; })
          .catch(() => this.emit("persistence-error"));
      }).catch(() => this.emit("persistence-error"));
      this.emit(authRejected ? "revoked" : "connection-failed");
      conn.available.resolve("fatal");
      await this.closeConnection(conn);
    })();
    void this.trackCleanup(task).catch(() => {});
  }

  private waitForConnection(conn: Connection, timeoutMs: number): Promise<Availability | "timeout"> {
    return Promise.race([
      conn.available.promise,
      delay(timeoutMs, "timeout" as const, { ref: false }),
    ]);
  }

  private async enrollInQueue(
    gatewayUrl: string, requestedName: string | undefined, signal: AbortSignal,
    authorize: (details: AuthorizationDetails) => void,
  ): Promise<StoredCredential> {
    let sessionToken: string | undefined;
    let registered: RegisteredDevice | undefined;
    let persisted = false;
    try {
      const code = await requestDeviceCode({ gatewayUrl, clientId: DEFAULT_CLIENT_ID, signal });
      signal.throwIfAborted();
      const verificationUrl = assertVerificationUrl(code.verificationUriComplete, gatewayUrl);
      if (verificationUrl.length > 2048 || code.userCode.length > 256) {
        throw new Error("invalid device authorization details");
      }
      this.emit("authorization-required");
      authorize({ verificationUrl, userCode: code.userCode });
      sessionToken = await pollForSessionToken({
        gatewayUrl, deviceCode: code.deviceCode, clientId: DEFAULT_CLIENT_ID,
        intervalSeconds: code.interval, expiresInSeconds: code.expiresIn, signal,
      });
      signal.throwIfAborted();
      registered = await registerDevice({
        gatewayUrl, sessionToken, name: requestedName ?? hostname(),
        platform: process.platform, signal,
      });
      signal.throwIfAborted();
      const credential: StoredCredential = {
        gatewayUrl, deviceId: registered.id, deviceToken: registered.token,
        deviceName: registered.name, platform: registered.platform,
      };
      try {
        await writeCredential(credential);
        signal.throwIfAborted();
        this.credential = credential;
        persisted = true;
        this.emit("registered");
        return credential;
      } catch (error) {
        this.credential = { gatewayUrl };
        await writeCredential({ gatewayUrl }).catch(() => this.emit("persistence-error"));
        throw error;
      }
    } finally {
      const cleanups: Array<Promise<unknown>> = [];
      if (sessionToken) cleanups.push(signOut({ gatewayUrl, sessionToken }));
      if (registered && !persisted) {
        cleanups.push(revokeSelf({
          gatewayUrl, deviceToken: registered.token,
          signal: AbortSignal.timeout(CLEANUP_CALL_TIMEOUT_MS),
        }).then((confirmed) => { if (!confirmed) this.emit("revoke-unconfirmed"); }));
      }
      if (cleanups.length > 0) await Promise.allSettled(cleanups);
    }
  }

  private async handleConnect(
    params: ConnectOptions | undefined,
    context: HandlerContext,
  ): Promise<{ status: DaemonStatus; firstSetup: boolean }> {
    await this.waitReady(context);
    if (this.stopping) throw new RpcError(503, "Daemon is stopping");
    const input = params ?? {};
    let requestedGateway: string | undefined;
    if (typeof input.gatewayUrl === "string" && input.gatewayUrl.trim()) {
      try {
        requestedGateway = normalizeGatewayUrl(input.gatewayUrl);
      } catch {
        throw new RpcError(INVALID_PARAMS, "Invalid gateway URL");
      }
    }
    const requestedName = typeof input.name === "string" && input.name.trim() ? input.name.trim() : undefined;
    const generation = this.connectGeneration.signal;
    const authSignal = AbortSignal.any([generation, context.signal, this.shutdownController.signal]);
    if (this.enrollment && !isRegisteredCredential(this.credential)) {
      throw new RpcError(409, "Device authorization is already in progress");
    }
    try {
      const committed = await this.serial<RegisteredCredential>(async () => {
        if (authSignal.aborted || this.stopping) throw new RpcError(ABORTED, "Request aborted");
        const existing = this.credential;
        const registered = isRegisteredCredential(existing);
        const storedGateway = existing?.gatewayUrl ?? null;
        if (requestedGateway && storedGateway && registered && requestedGateway !== storedGateway) {
          throw new RpcError(409, "Logout before switching gateway");
        }
        const target = requestedGateway ?? storedGateway ?? defaultGatewayUrl;
        const clearPartial = !registered && Boolean(existing &&
          (existing.deviceId || existing.deviceToken || existing.deviceName || existing.platform));
        if (!existing || existing.gatewayUrl !== target || clearPartial) {
          const credential = { gatewayUrl: target };
          await writeCredential(credential);
          this.credential = credential;
        }
        if (!this.stateExists || !this.state.desiredConnected) {
          const state = { ...this.state, desiredConnected: true };
          await writeDaemonState(state);
          this.state = state;
          this.stateExists = true;
        }
        if (!isRegisteredCredential(this.credential)) {
          const enrollment = new AbortController();
          this.enrollment = enrollment;
          try {
            const signal = AbortSignal.any([authSignal, enrollment.signal]);
            this.credential = await this.enrollInQueue(target, requestedName, signal, context.authorize);
          } catch (error) {
            if (authSignal.aborted || isAbortError(error)) {
              if (!this.stopping) this.emit("authorization-cancelled");
              throw new RpcError(ABORTED, "Request aborted");
            }
            this.emit("connection-failed");
            throw new RpcError(502, "Device authorization failed");
          } finally {
            if (this.enrollment === enrollment) this.enrollment = null;
          }
        }
        if (!isRegisteredCredential(this.credential)) throw new RpcError(500, "Device is not registered");
        return { ...this.credential };
      });
      if (generation.aborted || this.stopping) throw new RpcError(ABORTED, "Request aborted");
      const conn = await this.openDesiredConnection(committed);
      if (!conn) return { status: this.status(), firstSetup: false };
      const outcome = await this.waitForConnection(conn, CONNECT_WAIT_MS);
      if (outcome === "fatal" || conn.fatal) throw this.fatalRpcError(conn.fatal);
      if (outcome === "closed") throw new RpcError(ABORTED, "Request aborted");
      const firstSetup = await this.serial(async () => {
        if (authSignal.aborted || this.state.setupSeen || !isRegisteredCredential(this.credential)) return false;
        const state = { ...this.state, setupSeen: true };
        await writeDaemonState(state);
        this.state = state;
        return true;
      });
      return { status: this.status(), firstSetup };
    } catch (error) {
      if (error instanceof RpcError) throw error;
      if (isAbortError(error)) throw new RpcError(ABORTED, "Request aborted");
      this.emit("connection-failed");
      throw new RpcError(502, "Device connection failed");
    }
  }

  private async handleDisconnect(context: HandlerContext): Promise<DaemonStatus> {
    await this.waitReady(context);
    this.abortEnrollment();
    const conn = this.detachActiveConnection();
    const cleanup = conn ? this.closeConnection(conn) : this.cleanupChain;
    try {
      await this.serial(async () => {
        const state = { ...this.state, desiredConnected: false };
        await writeDaemonState(state);
        this.state = state;
        this.stateExists = true;
      });
    } finally {
      await cleanup;
    }
    if (conn) {
      if (!this.stopping) this.emit("disconnected");
    }
    return this.status();
  }

  private async handleLogout(context: HandlerContext): Promise<{ status: DaemonStatus; revokeConfirmed: boolean }> {
    await this.waitReady(context);
    this.abortEnrollment();
    const conn = this.detachActiveConnection();
    const cleanup = conn ? this.closeConnection(conn) : this.cleanupChain;
    const revokeConfirmed = await this.serial(async () => {
      const existing = this.credential;
      const revoke = existing?.deviceToken ? revokeSelf({
        gatewayUrl: existing.gatewayUrl,
        deviceToken: existing.deviceToken,
        signal: AbortSignal.timeout(5000),
      }) : Promise.resolve(true);
      try {
        const state = { ...this.state, desiredConnected: false };
        await writeDaemonState(state);
        this.state = state;
        this.stateExists = true;
        if (existing) {
          const credential = { gatewayUrl: existing.gatewayUrl };
          await writeCredential(credential);
          this.credential = credential;
        }
      } finally {
        await Promise.all([cleanup, revoke]);
      }
      return revoke;
    });
    this.emit(revokeConfirmed ? "logout" : "revoke-unconfirmed");
    return { status: this.status(), revokeConfirmed };
  }

  private async handleStop(): Promise<null> {
    await this.ready.promise;
    if (!this.stopScheduled) {
      this.stopScheduled = true;
      setTimeout(() => void this.shutdown(), 0);
    }
    return null;
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    this.shutdownPromise = (async () => {
      this.emit("stopping");
      if (!this.shutdownController.signal.aborted) this.shutdownController.abort();
      this.abortEnrollment();
      const conn = this.detachActiveConnection();
      const closePromise = conn ? this.closeConnection(conn) : Promise.resolve();
      this.ready.resolve();
      await Promise.allSettled([this.queue, closePromise, this.cleanupChain]);
      const listener = this.listener;
      this.listener = null;
      if (listener) await listener.close().catch(() => {});
      this.emit("stopped");
      this.done.resolve();
    })();
    return this.shutdownPromise;
  }

  handlers(): DaemonHandlers {
    return {
      status: async (_params, context) => {
        await this.waitReady(context);
        return this.status();
      },
      logs: async (params, context) => {
        await this.waitReady(context);
        return this.getLogs(params);
      },
      connect: (params, context) => this.handleConnect(params, context),
      disconnect: (_params, context) => this.handleDisconnect(context),
      logout: (_params, context) => this.handleLogout(context),
      stop: () => this.handleStop(),
    };
  }
}

export function createDaemonService(onEvent?: (event: DaemonLog) => void): DaemonService {
  return new DaemonService(deviceRuntimeConfigFromEnv(), onEvent);
}
