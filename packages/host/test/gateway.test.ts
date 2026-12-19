import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DEVICE_REPLACED_CLOSE_CODE,
  DeviceAuthRejectedError,
} from "@device-mcp/core";
import type { DeviceInfo, ToolDefinition } from "@device-mcp/core";
import { connectDevice } from "../dist/index.js";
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
  connections: number;
  hellos: unknown[];
  toolMessages: unknown[];
  fatals: Error[];
  opens: number;
  resultMessages: unknown[];
  close: () => Promise<void>;
}

interface MutableHost extends DeviceHost {
  setTools(tools: ToolDefinition[]): void;
}

function stubHost(deviceId: string): DeviceHost {
  const info: DeviceInfo = {
    id: deviceId,
    name: "host",
    platform: "linux",
    tools: [],
  };
  return {
    get info() {
      return info;
    },
    async describe() {
      return info;
    },
    subscribe() {
      return () => {};
    },
    async execute(input) {
      return {
        content: [{ type: "text", text: `ran ${input.name}` }],
      };
    },
  };
}

function mutableHost(deviceId: string): MutableHost {
  const listeners = new Set<(info: DeviceInfo) => void>();
  let info: DeviceInfo = {
    id: deviceId,
    name: "host",
    platform: "linux",
    tools: [],
  };
  return {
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
    setTools(tools) {
      info = { ...info, tools };
      for (const listener of listeners) listener(info);
    },
    async execute(input) {
      return {
        content: [{ type: "text", text: `ran ${input.name}` }],
      };
    },
  };
}

async function startGateway(
  onConnection: (ws: WebSocket, index: number) => void,
  upgradeStatus?: (index: number) => number | null,
  extraOptions?: Partial<
    Pick<ConnectDeviceOptions, "pingIntervalMs" | "pongTimeoutMs">
  >,
  hostFactory?: (deviceId: string) => DeviceHost,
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
  const toolMessages: unknown[] = [];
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
      if (type === "tools") toolMessages.push(parsed);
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
  const deviceId = crypto.randomUUID();
  const fatals: Error[] = [];
  let opens = 0;
  const handle = connectDevice({
    gatewayUrl: `http://127.0.0.1:${port}`,
    deviceId,
    token: "device-token",
    host: hostFactory ? hostFactory(deviceId) : stubHost(deviceId),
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
    get connections() {
      return connections;
    },
    hellos,
    toolMessages,
    fatals,
    get opens() {
      return getOpens();
    },
    resultMessages,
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

  it("sends tools snapshots with monotonic revisions after hello", async () => {
    let mutable: MutableHost | null = null;
    const gateway = await startGateway(
      () => {},
      undefined,
      undefined,
      (deviceId) => {
        mutable = mutableHost(deviceId);
        return mutable;
      },
    );
    const tool = (name: string) => ({
      name,
      description: `tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    });
    try {
      await waitFor(
        () => gateway.opens >= 1 && gateway.hellos.length === 1,
        "hello",
      );
      mutable!.setTools([tool("alpha_one")]);
      await waitFor(() => gateway.toolMessages.length === 1, "first tools update");
      mutable!.setTools([tool("alpha_one"), tool("alpha_two")]);
      await waitFor(() => gateway.toolMessages.length === 2, "second tools update");
      const first = gateway.toolMessages[0] as {
        type: string;
        revision: number;
        tools: Array<{ name: string }>;
      };
      const second = gateway.toolMessages[1] as {
        type: string;
        revision: number;
        tools: Array<{ name: string }>;
      };
      assert.equal(first.type, "tools");
      assert.equal(first.revision, 1);
      assert.deepEqual(first.tools.map((entry) => entry.name), ["alpha_one"]);
      assert.equal(second.type, "tools");
      assert.equal(second.revision, 2);
      assert.deepEqual(second.tools.map((entry) => entry.name), [
        "alpha_one",
        "alpha_two",
      ]);
    } finally {
      await gateway.close();
    }
  });

  it("resyncs latest tools through hello after reconnect without sending while offline", async () => {
    const sockets: WebSocket[] = [];
    let mutable: MutableHost | null = null;
    const gateway = await startGateway(
      (ws) => {
        sockets.push(ws);
      },
      undefined,
      undefined,
      (deviceId) => {
        mutable = mutableHost(deviceId);
        return mutable;
      },
    );
    const tool = (name: string) => ({
      name,
      description: `tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    });
    try {
      await waitFor(() => gateway.hellos.length === 1, "first hello");
      mutable!.setTools([tool("alpha_one")]);
      await waitFor(() => gateway.toolMessages.length === 1, "first update");
      sockets[0]!.terminate();
      await sleep(200);
      mutable!.setTools([tool("beta_one")]);
      await waitFor(() => gateway.hellos.length >= 2, "second hello");
      const secondHello = gateway.hellos[1] as {
        info?: { tools?: Array<{ name: string }> };
      };
      assert.deepEqual(
        secondHello.info?.tools?.map((entry) => entry.name),
        ["beta_one"],
      );
      assert.equal(gateway.toolMessages.length, 1);
      mutable!.setTools([tool("beta_one"), tool("beta_two")]);
      await waitFor(() => gateway.toolMessages.length === 2, "post reconnect update");
      const secondTools = gateway.toolMessages[1] as { revision: number };
      assert.equal(secondTools.revision, 2);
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
});
