export interface CliOptions {
  command: string;
  token?: string;
  gateway: string;
  pairingUrl: string;
  name?: string;
  mode: "ws" | "http";
  port: number;
  help: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "run";
  const rest = command === args[0] ? args.slice(1) : args;
  const get = (flag: string): string | undefined => {
    const index = rest.indexOf(flag);
    return index >= 0 ? rest[index + 1] : undefined;
  };
  const modeRaw = get("--mode") ?? "ws";
  return {
    command,
    token: get("--token"),
    gateway: get("--gateway") ?? process.env.DEVICE_MCP_GATEWAY ?? "http://127.0.0.1:7331",
    pairingUrl: get("--pairing-url") ?? process.env.DEVICE_MCP_PAIRING_URL ?? "http://127.0.0.1:5173",
    name: get("--name"),
    mode: modeRaw === "http" ? "http" : "ws",
    port: Number(get("--port") ?? "7332"),
    help: rest.includes("--help") || rest.includes("-h") || args.includes("--help"),
  };
}

export const helpText = `device-mcp — device CLI (temporary label)

Usage:
  device-mcp pair --token <setup-token> [--gateway <url>] [--pairing-url <url>] [--name <name>]
  device-mcp run [--mode ws|http] [--port <n>] [--gateway <url>]
  device-mcp status
  device-mcp unpair
  device-mcp --help

pair    Exchange a setup token, show a QR code (scan with phone to open the pairing URL), store a credential in the OS config dir (0600), then run.
run     Run the DeviceHost. Default transport is ws: outbound WebSocket client to the gateway (NAT friendly). Use --mode http --port <n> to serve HTTP instead (Tailscale / frp / tunnel / LAN).
status  Show stored credential (device id, gateway, config path).
unpair  Remove the stored credential.

Credential location:
  Linux   ~/.config/device-mcp/credentials.json
  macOS   ~/Library/Application Support/device-mcp/credentials.json
  Windows %APPDATA%\\device-mcp\\credentials.json`;
