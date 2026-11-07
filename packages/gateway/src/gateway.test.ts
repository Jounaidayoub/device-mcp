import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeDevice, DeviceRegistry } from "@device-mcp/core";
import Database from "better-sqlite3";
import { createApp } from "./app.js";
import {
  AUTH_RESOURCE,
  AuthError,
  createAuth,
  createVerifier,
  mintAccessToken,
  signUpUser,
  type AuthInstance,
} from "./auth.js";
import { loadLivePiMeta } from "./tool-metadata-live.js";

const PROTO = "2026-07-28";

let shared: Promise<{ instance: AuthInstance; verifier: Awaited<ReturnType<typeof createVerifier>> }> | undefined;
function authParts() {
  shared ??= (async () => {
    const instance = createAuth({
      database: new Database(":memory:"),
      secret: "gateway-test-secret-0123456789abcdef0123456789",
      baseURL: "http://127.0.0.1:3000/api/auth",
      disableJwksEncryption: true,
    });
    await instance.auth.handler(new Request(`${instance.baseURL}/jwks`));
    return { instance, verifier: await createVerifier(instance) };
  })();
  return shared;
}

async function tokenFor(sub: string, audience?: string): Promise<string> {
  const { instance } = await authParts();
  return mintAccessToken(instance, { sub, audience });
}

function envelope(params: Record<string, unknown> = {}) {
  return {
    ...params,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTO,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
}

async function rpc(
  app: ReturnType<typeof createApp>,
  body: Record<string, unknown>,
  token?: string,
) {
  const method = body.method;
  const request = {
    ...body,
    params: envelope(
      (body.params as Record<string, unknown> | undefined) ?? {},
    ),
  };
  const toolName = (body.params as Record<string, unknown> | undefined)?.name;
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "MCP-Protocol-Version": PROTO,
      ...(typeof method === "string" ? { "Mcp-Method": method } : {}),
      ...(typeof toolName === "string" ? { "Mcp-Name": toolName } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(request),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as {
    result?: {
      tools?: { name: string }[];
      serverInfo?: { name: string };
      content?: { text: string }[];
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
}

async function appFor(registry: DeviceRegistry) {
  const { instance, verifier } = await authParts();
  return createApp(registry, { auth: instance, verifier });
}

describe("gateway MCP shell with real JWT auth", () => {
  it("tools/list exposes list_devices + 4 device tools", async () => {
    const app = await appFor(new DeviceRegistry());
    const res = await rpc(app, { jsonrpc: "2.0", id: 1, method: "tools/list" }, await tokenFor("alice"));
    assert.deepEqual(
      res.result?.tools?.map((t) => t.name),
      ["list_devices", "read", "bash", "edit", "write"],
    );
  });

  it("unknown method is a protocol error", async () => {
    const app = await appFor(new DeviceRegistry());
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "nope",
        authorization: `Bearer ${await tokenFor("alice")}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "nope",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTO,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: { code: number } };
    assert.equal(body.error?.code, -32601);
  });

  it("list_devices returns only owned devices", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "mine", name: "mine", platform: "linux",
        tools: ["read"], ownerId: "alice",
      }).record,
    );
    registry.register(
      createFakeDevice({
        id: "theirs", name: "theirs", platform: "linux",
        tools: ["read"], ownerId: "bob",
      }).record,
    );
    const app = await appFor(registry);
    const res = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_devices", arguments: {} } },
      await tokenFor("alice"),
    );
    const text = res.result?.content?.[0]?.text ?? "";
    assert.match(text, /mine/);
    assert.doesNotMatch(text, /theirs/);
  });

  it("tools/call read routes via DeviceConnection", async () => {
    const registry = new DeviceRegistry();
    const { record } = createFakeDevice(
      { id: "d1", name: "d1", platform: "linux", tools: ["read", "bash", "edit", "write"], ownerId: "alice" },
      { read: async (_i, args) => ({ content: [{ type: "text" as const, text: `file:${args.path}` }] }) },
    );
    registry.register(record);
    const app = await appFor(registry);
    const res = await rpc(
      app,
      {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "read", arguments: { device: "d1", path: "a.txt" } },
      },
      await tokenFor("alice"),
    );
    assert.equal(res.result?.content?.[0]?.text, "file:a.txt");
  });

  it("owner check: other sub and missing device surface as tool errors", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "d1", name: "d1", platform: "linux", tools: ["read"], ownerId: "alice",
      }).record,
    );
    const app = await appFor(registry);
    const denied = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { device: "d1", path: "a" } } },
      await tokenFor("bob"),
    );
    assert.equal(denied.result?.isError, true);
    assert.match(denied.result?.content?.[0]?.text ?? "", /d1/);

    const missing = await rpc(
      app,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read", arguments: { device: "nope", path: "a" } } },
      await tokenFor("alice"),
    );
    assert.equal(missing.result?.isError, true);
    assert.match(missing.result?.content?.[0]?.text ?? "", /nope/);
  });

  it("tool args pass through to the device for host-side validation", async () => {
    const registry = new DeviceRegistry();
    registry.register(
      createFakeDevice({
        id: "d1", name: "d1", platform: "linux", tools: ["read"], ownerId: "alice",
      }).record,
    );
    const app = await appFor(registry);
    const res = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { device: "d1" } } },
      await tokenFor("alice"),
    );
    assert.equal(res.error, undefined);
    assert.notEqual(res.result?.isError, true);
    assert.match(res.result?.content?.[0]?.text ?? "", /read/);
  });

  it("unknown tool is a protocol error", async () => {
    const app = await appFor(new DeviceRegistry());
    const unknownTool = await rpc(app, {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "grep", arguments: {} },
    }, await tokenFor("alice"));
    assert.equal(unknownTool.error?.code, -32602);
  });

  it("missing bearer token is 401", async () => {
    const app = await appFor(new DeviceRegistry());
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTO, "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    });
    assert.equal(res.status, 401);
  });

  it("garbage bearer token is 401", async () => {
    const app = await appFor(new DeviceRegistry());
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "tools/list",
        authorization: "Bearer not-a-real-jwt",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTO, "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    });
    assert.equal(res.status, 401);
  });

  it("wrong audience token is 403", async () => {
    const app = await appFor(new DeviceRegistry());
    const token = await tokenFor("alice", "https://other.local/mcp");
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "tools/list",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTO, "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    });
    assert.equal(res.status, 403);
  });

  it("verifier rejects expired and azp-less tokens", async () => {
    const { instance, verifier } = await authParts();
    const expired = await mintAccessToken(instance, { sub: "alice", expiresInSeconds: -1 });
    await assert.rejects(verifier.verify(expired), AuthError);
    const { SignJWT, importJWK } = await import("jose");
    const row = instance.database.prepare("SELECT privateKey, alg FROM jwks ORDER BY createdAt DESC LIMIT 1").get() as { privateKey: string; alg: string };
    const parsedKey = JSON.parse(row.privateKey) as unknown;
    const key = await importJWK(
      (typeof parsedKey === "string" ? JSON.parse(parsedKey) : parsedKey) as never,
      row.alg ?? "EdDSA",
    );
    const noAzp = await new SignJWT({ sub: "alice" })
      .setProtectedHeader({ alg: row.alg ?? "EdDSA" })
      .setIssuer(instance.baseURL)
      .setAudience(AUTH_RESOURCE)
      .setExpirationTime("300s")
      .sign(key);
    await assert.rejects(verifier.verify(noAzp), AuthError);
  });

  it("signUpEmail creates a user usable as token subject", async () => {
    const instance = createAuth({
      database: new Database(":memory:"),
      secret: "gateway-test-secret-0123456789abcdef0123456789",
      baseURL: "http://127.0.0.1:3000/api/auth",
      disableJwksEncryption: true,
    });
    await instance.auth.handler(new Request(`${instance.baseURL}/jwks`));
    const user = await signUpUser(instance, "verify@example.test", "verify-password-1234567890");
    assert.ok(user.id.length > 0);
    const verifier = await createVerifier(instance);
    const token = await mintAccessToken(instance, { sub: user.id });
    assert.deepEqual(await verifier.verify(token), { sub: user.id, azp: "test-client" });
  });

  it("x-sub stub works only when AUTH_STUB=1", async () => {
    const app = createApp(new DeviceRegistry(), { authStub: true });
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "tools/list",
        "x-sub": "stub-user",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTO, "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    });
    assert.equal(res.status, 200);
  });

  it("GET /health ok", async () => {
    const app = await appFor(new DeviceRegistry());
    const health = await app.request("/health");
    assert.equal(health.status, 200);
  });

  it("tools/list descriptions equal Pi descriptions", async () => {
    const app = await appFor(new DeviceRegistry());
    const token = await tokenFor("alice");
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTO,
        "Mcp-Method": "tools/list",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTO, "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result?: { tools?: { name: string; description?: string }[] };
    };
    const live = await loadLivePiMeta(process.cwd());
    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));
    for (const name of ["read", "bash", "edit", "write"] as const) {
      const listed = byName.get(name)?.description ?? "";
      const piDesc = live[name]?.description ?? "";
      assert.ok(piDesc.length > 40, `pi description for ${name} unexpectedly short`);
      assert.equal(listed.trim(), piDesc.trim(), `description for ${name} must equal Pi`);
      assert.notEqual(listed.trim(), `Run ${name} on the given device.`);
    }
  });
});
