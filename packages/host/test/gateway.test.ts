import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DeviceAuthRejectedError,
} from "@device-mcp/core";
import type { DeviceInfo } from "@device-mcp/core";
import { connectDevice, createDeviceHost } from "../dist/index.js";
import type { ConnectDeviceOptions, DeviceHost } from "../dist/index.js";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  condition: () => boolean,
  label: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(40);
  }
  throw new Error(`timeout waiting for ${label}`);
}

interface Harness {
  gatewayUrl: string;
  deviceId: string;
  connections: number;
  hellos: unknown[];
  hostChanged: unknown[];
  fatals: Error[];
  opens: number;
  resultMessages: unknown[];
  setHostInfo?: (info: DeviceInfo) => void;
  close: () => Promise<void>;
}

function stubHost(deviceId: string): {
  host: DeviceHost;
  setInfo: (info: DeviceInfo) => void;
} {
  let info: DeviceInfo = {
    id: deviceId,
    name: "host",
    platform: "linux",
    tools: [],
  };
  const listeners = new Set<(next: DeviceInfo) => void>();
  const host: DeviceHost = {
    get info() {
      return info;
    },
    async describe() {
      return info;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async execute(input) {
      return {
        content: [{ type: "text", text: `ran ${input.name}` }],
      };
    },
  };
  const setInfo = (next: DeviceInfo): void => {
    info = next;
    for (const listener of [...listeners]) listener(info);
  };
  return { host, setInfo };
}

async function startGateway(
  onConnection: (ws: WebSocket, index: number) => void,
  upgradeStatus?: (index: number) => number | null,
  extraOptions?: Partial<
    Pick<ConnectDeviceOptions, "pingIntervalMs" | "pongTimeoutMs">
  >,
  realHost?: DeviceHost,
): Promise<Harness> {
  const server = createServer(
    (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("expected websocket");
    },
  );
  const wss = new WebSocketServer({ noServer: true });
  let connections = 0;
  const hellos: unknown[] = [];
  const hostChanged: unknown[] = [];
  const resultMessages: unknown[] = [];
  server.on("upgrade", (req, socket, head) => {
    connections += 1;
    const status = upgradeStatus?.(connections) ?? null;
    if (status !== null) {
      socket.write(
        `HTTP/1.1 ${status} Status\r\nConnection: close\r\n\r\n`,
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });
  wss.on("connection", (ws: WebSocket) => {
    const index = connections;
    ws.on("message", (data) => {
      const text = data.toString();
      if (text === "ping") return;
      const parsed: unknown = JSON.parse(text);
      const type = (parsed as { type?: unknown }).type;
      if (type === "hello") hellos.push(parsed);
      if (type === "hostChanged") hostChanged.push(parsed);
      if (type === "result") resultMessages.push(parsed);
    });
    onConnection(ws, index);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  const deviceId = realHost?.info.id ?? crypto.randomUUID();
  const stub = realHost ? null : stubHost(deviceId);
  const fatals: Error[] = [];
  let opens = 0;
  const handle = connectDevice({
    gatewayUrl: `http://127.0.0.1:${port}`,
    deviceId,
    token: "device-token",
    host: realHost ?? stub!.host,
    onFatal: (error) => {
      fatals.push(error);
    },
    onOpen: () => {
      opens += 1;
    },
    ...extraOptions,
  });
  const getOpens = () => opens;
  return {
    gatewayUrl: `http://127.0.0.1:${port}`,
    deviceId,
    get connections() {
      return connections;
    },
    hellos,
    hostChanged,
    fatals,
    get opens() {
      return getOpens();
    },
    resultMessages,
    setHostInfo: stub?.setInfo,
    close: async () => {
      handle.close();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("connectDevice", () => {
  it("handshake 401 is fatal auth without retry", async () => {
    const gateway = await startGateway(() => {}, () => 401);
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      const error = gateway.fatals[0];
      assert.ok(error instanceof DeviceAuthRejectedError);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
      assert.equal(gateway.fatals.length, 1);
    } finally {
      await gateway.close();
    }
  });

  it("handshake 403 is fatal auth without retry", async () => {
    const gateway = await startGateway(() => {}, () => 403);
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      assert.ok(gateway.fatals[0] instanceof DeviceAuthRejectedError);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
    } finally {
      await gateway.close();
    }
  });

  it("close 4001 is fatal auth without retry", async () => {
    const gateway = await startGateway((ws) => {
      ws.on("message", () => {
        ws.close(4001, "device revoked");
      });
    });
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      assert.ok(gateway.fatals[0] instanceof DeviceAuthRejectedError);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
    } finally {
      await gateway.close();
    }
  });

  it("close 4000 (replaced) stops reconnecting without retry", async () => {
    const gateway = await startGateway((ws) => {
      ws.on("message", () => {
        ws.close(DEVICE_REPLACED_CLOSE_CODE, "replaced");
      });
    });
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      assert.match(gateway.fatals[0]!.message, /4000/);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
    } finally {
      await gateway.close();
    }
  });

  it("unresponsive half-open socket triggers ping/pong timeout and reconnects", async () => {
    let pings = 0;
    const gateway = await startGateway(
      (ws, index) => {
        ws.on("message", (data) => {
          if (data.toString() === "ping") {
            pings += 1;
            if (index >= 2) {
              ws.send("pong");
            }
          }
        });
      },
      undefined,
      { pingIntervalMs: 60, pongTimeoutMs: 80 },
    );
    try {
      await waitFor(() => gateway.connections >= 2, "reconnect after pong timeout");
      await waitFor(() => gateway.hellos.length >= 2, "second hello");
      await sleep(220);
      assert.equal(gateway.connections, 2);
      assert.ok(pings >= 2);
      assert.equal(gateway.fatals.length, 0);
    } finally {
      await gateway.close();
    }
  });

  it("close 4009 is fatal without retry", async () => {
    const gateway = await startGateway((ws) => {
      ws.on("message", () => {
        ws.close(4009, "replaced");
      });
    });
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      assert.match(gateway.fatals[0]!.message, /4009/);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
    } finally {
      await gateway.close();
    }
  });

  it("close 1008 is fatal without retry", async () => {
    const gateway = await startGateway((ws) => {
      ws.on("message", () => {
        ws.close(1008, "invalid wire");
      });
    });
    try {
      await waitFor(() => gateway.fatals.length === 1, "fatal");
      assert.match(gateway.fatals[0]!.message, /1008/);
      await sleep(1400);
      assert.equal(gateway.connections, 1);
    } finally {
      await gateway.close();
    }
  });

  it("close 1006 retries", async () => {
    const gateway = await startGateway((ws, index) => {
      if (index === 1) {
        ws.on("message", () => {
          ws.terminate();
        });
      }
    });
    try {
      await waitFor(() => gateway.connections >= 2, "second connection");
      await waitFor(() => gateway.hellos.length >= 2, "hellos");
      assert.equal(gateway.fatals.length, 0);
    } finally {
      await gateway.close();
    }
  });

  it("handshake 500 retries then opens", async () => {
    const gateway = await startGateway(
      () => {},
      (index) => (index === 1 ? 500 : null),
    );
    try {
      await waitFor(() => gateway.opens >= 1, "open");
      assert.ok(gateway.connections >= 2);
      assert.equal(gateway.fatals.length, 0);
      await waitFor(() => gateway.hellos.length >= 1, "hello");
    } finally {
      await gateway.close();
    }
  });

  it("onOpen fires after hello and call returns result", async () => {
    const callId = crypto.randomUUID();
    const gateway = await startGateway((ws) => {
      let sent = false;
      ws.on("message", (data) => {
        const parsed = JSON.parse(data.toString()) as { type?: unknown };
        if (parsed.type === "hello" && !sent) {
          sent = true;
          ws.send(
            JSON.stringify({
              type: "call",
              call: { id: callId, name: "bash", arguments: { command: "echo" } },
            }),
          );
        }
      });
    });
    try {
      await waitFor(() => gateway.opens >= 1, "open");
      await waitFor(() => gateway.hellos.length === 1, "hello");
      const hello = gateway.hellos[0] as {
        info?: { id?: unknown; name?: unknown };
      };
      assert.equal(typeof hello.info?.id, "string");
      assert.equal(typeof hello.info?.name, "string");
      await waitFor(() => gateway.resultMessages.length === 1, "result");
      const result = gateway.resultMessages[0] as {
        id?: unknown;
        result?: { content?: Array<{ text?: unknown }>; isError?: unknown };
      };
      assert.equal(result.id, callId);
      assert.match(
        String(result.result?.content?.[0]?.text ?? ""),
        /ran bash/,
      );
      assert.notEqual(result.result?.isError, true);
    } finally {
      await gateway.close();
    }
  });

  it(
    "does not send late result on a new socket after reconnect",
    { skip: process.platform === "win32" },
    async () => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "device-mcp-gateway-"));
      const fifoPath = path.join(cwd, "pending");
      execFileSync("mkfifo", [fifoPath]);
      const host = createDeviceHost({
        id: crypto.randomUUID(),
        name: "host",
        cwd,
      });
      const callId = crypto.randomUUID();
      const nextCallId = crypto.randomUUID();
      let firstSocket: WebSocket | null = null;
      let secondSocket: WebSocket | null = null;
      let pendingReader: fs.promises.FileHandle | null = null;
      const gateway = await startGateway(
        (ws, index) => {
          if (index === 1) firstSocket = ws;
          if (index === 2) secondSocket = ws;
          if (index !== 1) return;
          ws.on("message", (data) => {
            const parsed = JSON.parse(data.toString()) as { type?: unknown };
            if (parsed.type !== "hello") return;
            ws.send(
              JSON.stringify({
                type: "call",
                call: {
                  id: callId,
                  name: "write",
                  arguments: {
                    path: "pending",
                    content: "x".repeat(8 * 1024 * 1024),
                  },
                },
              }),
            );
          });
        },
        undefined,
        undefined,
        host,
      );
      try {
        pendingReader = await fs.promises.open(
          fifoPath,
          fs.constants.O_RDONLY | fs.constants.O_NONBLOCK,
        );
        const probe = Buffer.alloc(1);
        let writerStarted = false;
        await waitFor(() => {
          if (!writerStarted) {
            try {
              const bytes = fs.readSync(pendingReader!.fd, probe, 0, 1, null);
              if (bytes > 0) writerStarted = true;
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (code !== "EAGAIN" && code !== "EWOULDBLOCK") throw error;
            }
          }
          return writerStarted && gateway.hellos.length === 1;
        }, "pending write");
        firstSocket!.terminate();
        await waitFor(
          () => gateway.connections >= 2 && gateway.hellos.length >= 2,
          "reconnect",
        );
        fs.unlinkSync(fifoPath);
        fs.writeFileSync(fifoPath, "initial");
        secondSocket!.send(
          JSON.stringify({
            type: "call",
            call: {
              id: nextCallId,
              name: "write",
              arguments: { path: "pending", content: "next" },
            },
          }),
        );
        await pendingReader.close();
        pendingReader = null;
        await waitFor(
          () =>
            fs.readFileSync(fifoPath, "utf8") === "next" &&
            gateway.resultMessages.length >= 1,
          "active call result",
        );
        const results = gateway.resultMessages.map(
          (message) => (message as { id?: unknown }).id,
        );
        assert.deepEqual(results, [nextCallId]);
        assert.notEqual(results.includes(callId), true);
        assert.equal(gateway.fatals.length, 0);
      } finally {
        await pendingReader?.close().catch(() => {});
        await gateway.close();
        await host.close?.();
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

  it("sends hello on open then hostChanged with full info on host change", async () => {
    const gateway = await startGateway(() => {});
    try {
      await waitFor(() => gateway.hellos.length === 1, "hello");
      const nextInfo: DeviceInfo = {
        id: gateway.deviceId,
        name: "host",
        platform: "linux",
        tools: [
          {
            name: "dynamic_tool",
            description: "Dynamic",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      gateway.setHostInfo!(nextInfo);
      await waitFor(() => gateway.hostChanged.length === 1, "hostChanged");
      assert.deepEqual(gateway.hostChanged[0], {
        type: "hostChanged",
        info: nextInfo,
      });
      const hello = gateway.hellos[0] as { info?: { tools?: unknown[] } };
      assert.equal(hello.info?.tools?.length, 0);
    } finally {
      await gateway.close();
    }
  });

  it("does not send while offline and sends latest info in reconnect hello", async () => {
    let firstClosed = false;
    const gateway = await startGateway((ws, index) => {
      if (index !== 1) return;
      ws.on("close", () => {
        firstClosed = true;
      });
      ws.on("message", (data) => {
        const parsed = JSON.parse(data.toString()) as { type?: unknown };
        if (parsed.type === "hello") ws.terminate();
      });
    });
    try {
      await waitFor(
        () => gateway.hellos.length === 1 && firstClosed,
        "first connection offline",
      );
      const nextInfo: DeviceInfo = {
        id: gateway.deviceId,
        name: "host",
        platform: "linux",
        tools: [
          {
            name: "offline_tool",
            description: "Offline",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      gateway.setHostInfo!(nextInfo);
      assert.equal(gateway.hostChanged.length, 0);
      await waitFor(() => gateway.hellos.length >= 2, "reconnect hello");
      assert.equal(gateway.hostChanged.length, 0);
      const hello = gateway.hellos[1] as { info?: DeviceInfo };
      assert.deepEqual(hello.info, nextInfo);
      await sleep(120);
      assert.equal(gateway.hostChanged.length, 0);
    } finally {
      await gateway.close();
    }
  });
});
