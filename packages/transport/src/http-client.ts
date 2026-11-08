import {
  AuthFailedError,
  DeviceOfflineError,
  InvalidWireError,
  parseDeviceInfo,
  parseToolCallInput,
  parseToolCallResult,
  type DeviceConnection,
  type DeviceInfo,
  type ToolCallInput,
  type ToolCallResult,
} from "@device-mcp/core";
import { errorText } from "./dispatch.js";

export interface HttpDeviceConnectionOptions {
  url: string;
  token?: string;
  deviceId?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

function trimUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export class HttpDeviceConnection implements DeviceConnection {
  private readonly base: string;
  private readonly token?: string;
  private readonly deviceId: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpDeviceConnectionOptions) {
    this.base = trimUrl(options.url);
    this.token = options.token;
    this.deviceId = options.deviceId ?? "unknown";
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchFn = options.fetchFn ?? ((...args: [string | Request | URL, RequestInit?]) => fetch(...args));
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async request(
    path: string,
    init: RequestInit,
    external?: AbortSignal,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort(external?.reason);
    external?.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.fetchFn(`${this.base}${path}`, {
        ...init,
        headers: this.headers(),
        signal: controller.signal,
      });
    } catch (cause) {
      if (external?.aborted) throw new DeviceOfflineError(this.deviceId);
      throw new DeviceOfflineError(this.deviceId);
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    }
  }

  private async checkStatus(response: Response): Promise<void> {
    if (response.status === 401 || response.status === 403) {
      throw new AuthFailedError(this.deviceId, "http");
    }
    if (response.status === 400) {
      const body = await response.text().catch(() => "");
      throw new InvalidWireError(`HTTP 400: ${body}`);
    }
    if (!response.ok) throw new DeviceOfflineError(this.deviceId);
  }

  async describe(): Promise<DeviceInfo> {
    const response = await this.request("/info", { method: "GET" });
    await this.checkStatus(response);
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      throw new InvalidWireError(`GET /info: ${errorText(cause)}`, cause);
    }
    return parseDeviceInfo(body);
  }

  async call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult> {
    const parsed = parseToolCallInput(input);
    const response = await this.request(`/tools/${parsed.name}`, {
      method: "POST",
      body: JSON.stringify(parsed),
    }, signal);
    await this.checkStatus(response);
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      throw new InvalidWireError(`POST /tools/${parsed.name}: ${errorText(cause)}`, cause);
    }
    return parseToolCallResult(body);
  }

  cancel(id: string): void {
    void this.request("/cancel", {
      method: "POST",
      body: JSON.stringify({ id }),
    }).catch(() => undefined);
  }
}
