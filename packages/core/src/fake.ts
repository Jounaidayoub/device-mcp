import {
  parseToolCallInput,
  textResult,
  type ToolCallInput,
  type ToolCallResult,
  type ToolName,
} from "./call.js";
import type {
  DeviceConnection,
  DeviceInfo,
  DeviceRecord,
} from "./device.js";
import { DeviceOfflineError } from "./errors.js";

export type FakeToolHandler = (
  input: ToolCallInput,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<ToolCallResult> | ToolCallResult;

export class InMemoryDeviceConnection implements DeviceConnection {
  readonly calls: ToolCallInput[] = [];
  readonly cancels: string[] = [];
  private online = true;

  constructor(
    private readonly info: DeviceInfo,
    private readonly handlers: Partial<Record<ToolName, FakeToolHandler>> = {},
  ) {}

  setOnline(online: boolean): void {
    this.online = online;
  }

  get isOnline(): boolean {
    return this.online;
  }

  async describe(): Promise<DeviceInfo> {
    if (!this.online) throw new DeviceOfflineError(this.info.id);
    return this.info;
  }

  async call(input: ToolCallInput, signal?: AbortSignal): Promise<ToolCallResult> {
    if (!this.online) throw new DeviceOfflineError(this.info.id);
    const parsed = parseToolCallInput(input);
    this.calls.push(parsed);
    const handler = this.handlers[parsed.name];
    if (handler) return handler(parsed, parsed.arguments, signal);
    return textResult(`${parsed.name}: ${JSON.stringify(parsed.arguments)}`);
  }

  cancel(id: string): void {
    this.cancels.push(id);
  }
}

export function createFakeDevice(
  info: DeviceInfo,
  handlers?: Partial<Record<ToolName, FakeToolHandler>>,
): { record: DeviceRecord; connection: InMemoryDeviceConnection } {
  const connection = new InMemoryDeviceConnection(info, handlers);
  return { record: { info, connection }, connection };
}
