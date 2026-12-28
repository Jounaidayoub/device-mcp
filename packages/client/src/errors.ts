export class DaemonUnavailableError extends Error {
  constructor() {
    super("Device MCP daemon is not running");
    this.name = "DaemonUnavailableError";
  }
}

export class DaemonAlreadyRunningError extends Error {
  constructor() {
    super("Device MCP daemon is already running");
    this.name = "DaemonAlreadyRunningError";
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}
