import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { duplexPair } from "node:stream";
import {
  RpcError,
  requestOverConnection,
  serveConnection,
  type DaemonHandlers,
  type DaemonStatus,
} from "../dist/rpc.js";

const status: DaemonStatus = {
  running: true,
  registered: true,
  connected: false,
  gatewayUrl: "https://gateway.example",
  deviceId: "device-id",
  name: "device-name",
};

function handlers(overrides: Partial<DaemonHandlers> = {}): DaemonHandlers {
  return {
    status: () => status,
    logs: ({ after }) => [
      { sequence: 1, timestamp: "2026-01-01T00:00:00.000Z", event: `after-${after}` },
    ],
    connect: () => ({ status, firstSetup: false }),
    disconnect: () => status,
    logout: () => ({ status, revokeConfirmed: true }),
    stop: () => null,
    ...overrides,
  };
}

function lineReader(duplex: NodeJS.ReadableStream): () => Promise<string> {
  let buffer = "";
  const queued: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  duplex.on("data", (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (;;) {
      const index = buffer.indexOf("\n");
      if (index === -1) return;
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else queued.push(line);
    }
  });
  return () =>
    new Promise((resolve) => {
      const line = queued.shift();
      if (line !== undefined) {
        resolve(line);
        return;
      }
      waiters.push(resolve);
    });
}

describe("daemon rpc", () => {
  it("round trips methods and scopes authorization by request id", async () => {
    const [client, server] = duplexPair();
    serveConnection(
      server,
      handlers({
        connect: (_params, { authorize }) => {
          authorize({ verificationUrl: "https://verify.example", userCode: "ABCD" });
          authorize({ verificationUrl: "https://ignored.example", userCode: "WXYZ" });
          return { status: { ...status, connected: true }, firstSetup: true };
        },
      }),
    );
    const auth: Array<{ verificationUrl: string; userCode: string }> = [];
    const result = await requestOverConnection(client, "connect", {}, {
      onAuthorization: (details) => auth.push(details),
    });
    assert.deepEqual(auth, [
      { verificationUrl: "https://verify.example", userCode: "ABCD" },
    ]);
    assert.equal(result.status.connected, true);
    assert.equal(result.firstSetup, true);
    client.destroy();
    server.destroy();
  });

  it("validates params and results and redacts unknown errors", async () => {
    const [undefinedClient, undefinedServer] = duplexPair();
    await assert.rejects(
      requestOverConnection(undefinedClient, "logs", { after: undefined }),
      (error: unknown) => error instanceof RpcError && error.code === -32602,
    );
    undefinedClient.destroy();
    undefinedServer.destroy();

    const [client, server] = duplexPair();
    serveConnection(
      server,
      handlers({
        status: () => {
          throw new Error("secret token");
        },
      }),
    );
    await assert.rejects(
      requestOverConnection(client, "status", undefined),
      (error: unknown) =>
        error instanceof RpcError &&
        error.code === -32603 &&
        error.message === "Internal error",
    );
    client.destroy();
    server.destroy();

    const [invalidClient, invalidServer] = duplexPair();
    serveConnection(invalidServer, handlers({ status: () => ({ ...status, extra: true }) as DaemonStatus }));
    await assert.rejects(
      requestOverConnection(invalidClient, "status", undefined),
      (error: unknown) => error instanceof RpcError && error.code === -32603,
    );
    invalidClient.destroy();
    invalidServer.destroy();

    const [paramClient, paramServer] = duplexPair();
    serveConnection(paramServer, handlers());
    await assert.rejects(
      requestOverConnection(paramClient, "logs", { after: -1 }),
      (error: unknown) => error instanceof RpcError && error.code === -32602,
    );
    paramClient.destroy();
    paramServer.destroy();
  });

  it("preserves public rpc errors and rejects tokens in notifications", async () => {
    const [client, server] = duplexPair();
    serveConnection(
      server,
      handlers({
        status: () => {
          throw new RpcError(409, "Conflict");
        },
      }),
    );
    await assert.rejects(
      requestOverConnection(client, "status", undefined),
      (error: unknown) =>
        error instanceof RpcError && error.code === 409 && error.message === "Conflict",
    );
    client.destroy();
    server.destroy();

    const [rawClient, rawServer] = duplexPair();
    const readFrame = lineReader(rawServer);
    const pending = requestOverConnection(rawClient, "connect", {});
    const request = JSON.parse(await readFrame()) as { id: string };
    rawServer.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "authorization",
        params: {
          requestId: request.id,
          verificationUrl: "https://verify.example",
          userCode: "ABCD",
          token: "secret",
        },
      })}\n`,
    );
    await assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof RpcError &&
        error.code === -32003 &&
        !error.message.includes("secret"),
    );
    rawClient.destroy();
    rawServer.destroy();
  });

  it("enforces utf8 newline framing and server input validation", async () => {
    const [client, server] = duplexPair();
    const readFrame = lineReader(client);
    serveConnection(server, handlers());
    client.write("not json\n");
    const parse = JSON.parse(await readFrame()) as { id: null; error: { code: number } };
    assert.equal(parse.id, null);
    assert.equal(parse.error.code, -32700);
    client.destroy();
    server.destroy();

    const [methodClient, methodServer] = duplexPair();
    const readMethod = lineReader(methodClient);
    serveConnection(methodServer, handlers());
    methodClient.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "unknown", method: "nope" })}\n`,
    );
    const method = JSON.parse(await readMethod()) as {
      id: string;
      error: { code: number };
    };
    assert.equal(method.id, "unknown");
    assert.equal(method.error.code, -32601);
    methodClient.destroy();
    methodServer.destroy();

    const [binaryClient, binaryServer] = duplexPair();
    const readBinary = lineReader(binaryClient);
    serveConnection(binaryServer, handlers());
    binaryClient.write(Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 0x0a]));
    const invalidUtf8 = JSON.parse(await readBinary()) as {
      error: { code: number };
    };
    assert.equal(invalidUtf8.error.code, -32700);
    binaryClient.destroy();
    binaryServer.destroy();

    const [envelopeClient, envelopeServer] = duplexPair();
    const readEnvelope = lineReader(envelopeClient);
    let invoked = false;
    serveConnection(envelopeServer, handlers({
      status: () => {
        invoked = true;
        return status;
      },
    }));
    envelopeClient.write(`${JSON.stringify({ jsonrpc: "2.0", id: "bad-envelope", method: "status", extra: true })}\n`);
    const invalidEnvelope = JSON.parse(await readEnvelope()) as { id: string; error: { code: number } };
    assert.equal(invalidEnvelope.error.code, -32600);
    assert.equal(invalidEnvelope.id, "bad-envelope");
    assert.equal(invoked, false);
    envelopeClient.destroy();
    envelopeServer.destroy();

    const [protoClient, protoServer] = duplexPair();
    const readProto = lineReader(protoClient);
    serveConnection(protoServer, handlers());
    protoClient.write('{"jsonrpc":"2.0","id":"proto","method":"status","__proto__":null}\n');
    const invalidProto = JSON.parse(await readProto()) as { error: { code: number } };
    assert.equal(invalidProto.error.code, -32600);
    protoClient.destroy();
    protoServer.destroy();
  });

  it("honors disconnect abort and preserves response writes under backpressure", async () => {
    const [abortClient, abortServer] = duplexPair();
    let aborted = false;
    let startedResolve: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    serveConnection(
      abortServer,
      handlers({
        status: async (_params, { signal }) => {
          startedResolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          throw new Error("aborted");
        },
      }),
    );
    const pending = requestOverConnection(abortClient, "status", undefined);
    await started;
    abortClient.destroy();
    await assert.rejects(pending);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(aborted, true);
    abortServer.destroy();

    const [slowClient, slowServer] = duplexPair({
      writableHighWaterMark: 8,
      readableHighWaterMark: 8,
    });
    serveConnection(slowServer, handlers());
    slowClient.pause();
    slowClient.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "slow", method: "logs", params: {} })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(slowServer.destroyed, false);
    slowClient.resume();
    const response = JSON.parse(await lineReader(slowClient)()) as {
      result: Array<{ event: string }>;
    };
    assert.equal(response.result[0]?.event, "after-undefined");
    slowClient.destroy();
    slowServer.destroy();
  });

  it("stops accepting a second request on the same connection", async () => {
    const [client, server] = duplexPair();
    const readFrame = lineReader(client);
    let calls = 0;
    serveConnection(
      server,
      handlers({
        status: () => {
          calls += 1;
          return status;
        },
      }),
    );
    client.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "one", method: "status" })}\n` +
        `${JSON.stringify({ jsonrpc: "2.0", id: "two", method: "status" })}\n`,
    );
    const first = JSON.parse(await readFrame()) as { id: string };
    assert.equal(first.id, "one");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls, 1);
    client.destroy();
    server.destroy();
  });
});
