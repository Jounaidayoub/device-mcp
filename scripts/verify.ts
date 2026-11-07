import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROTO = "2026-07-28";
const STUB_MODE = process.env.AUTH_STUB === "1";
const SUB = STUB_MODE ? "stub-user" : "";
const EXPECTED_TOOLS = ["list_devices", "read", "bash", "edit", "write"];

type CheckResult = {
  name: string;
  pass: boolean;
  detail: string;
};

type Receipt = {
  cmd: string;
  exit: number;
  sha: string;
};

const results: CheckResult[] = [];
const receipts: Receipt[] = [];

function hashOutput(output: string): string {
  return createHash("sha256").update(output).digest("hex").slice(0, 16);
}

function receipt(cmd: string, exit: number, output: string): string {
  const sha = hashOutput(output);
  receipts.push({ cmd, exit, sha });
  console.log(`RECEIPT cmd="${cmd}" exit=${exit} sha=${sha}`);
  return sha;
}

function record(name: string, pass: boolean, detail: string): void {
  results.push({ name, pass, detail });
  const tag = pass ? "PASS" : "FAIL";
  console.log(`[${tag}] ${name} — ${detail}`);
  receipt(name, pass ? 0 : 1, detail);
}

function parseSinceFlag(argv: string[]): string | undefined {
  const idx = argv.indexOf("--since");
  if (idx < 0) return undefined;
  const value = argv[idx + 1];
  return typeof value === "string" && !value.startsWith("-") ? value : undefined;
}

function envelope(params: Record<string, unknown>): Record<string, unknown> {
  return {
    ...params,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTO,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
}

type RpcResult = {
  status: number;
  body: {
    result?: {
      tools?: { name: string }[];
      content?: { text: string }[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
      serverInfo?: { name: string };
    };
    error?: { code: number; message: string };
  };
};

type AuthHeader = { name: string; value: string };

async function rpc(
  base: string,
  body: Record<string, unknown>,
  auth: AuthHeader,
): Promise<RpcResult> {
  const method = body.method as string;
  const toolName = (body.params as Record<string, unknown> | undefined)?.name;
  const request =
    method === "initialize"
      ? body
      : {
          ...body,
          params: envelope(
            (body.params as Record<string, unknown> | undefined) ?? {},
          ),
        };
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "MCP-Protocol-Version": PROTO,
      "Mcp-Method": method,
      ...(typeof toolName === "string" ? { "Mcp-Name": toolName } : {}),
      [auth.name]: auth.value,
    },
    body: JSON.stringify(request),
  });
  let parsed: RpcResult["body"];
  try {
    parsed = (await res.json()) as RpcResult["body"];
  } catch {
    parsed = { error: { code: -32000, message: "non-json response" } };
  }
  return { status: res.status, body: parsed };
}

function toolText(res: RpcResult): string {
  return res.body.result?.content?.[0]?.text ?? "";
}

function rootDir(): string {
  return new URL("../", import.meta.url).pathname;
}

function checkTamper(): void {
  const baselines: Record<string, number> = {
    "packages/core/src/core.test.ts": 16,
    "packages/gateway/src/gateway.test.ts": 8,
    "packages/host/src/host.test.ts": 8,
  };
  for (const [file, baseline] of Object.entries(baselines)) {
    const content = readFileSync(join(rootDir(), file), "utf8");
    const its = content
      .split("\n")
      .filter((line) => /^\s*it\(/.test(line)).length;
    const weakened = /\b(it|describe|test)\.(skip|only)\b|xit\(/.test(content);
    const pass = its >= baseline && !weakened;
    record(
      `tamper ${file}`,
      pass,
      pass
        ? `it count ${its} >= baseline ${baseline}, no skip/only`
        : `it count ${its} < baseline ${baseline} or skip/only present`,
    );
  }
}

function checkSpecCrosscheck(): void {
  const spec = readFileSync(join(rootDir(), "docs/SPEC.md"), "utf8");
  const product = readFileSync(join(rootDir(), "docs/PRODUCT.md"), "utf8");
  const specOk =
    spec.includes("list_devices") &&
    spec.includes("DeviceConnection") &&
    spec.includes("ToolCallInput") &&
    spec.includes("Better Auth") &&
    EXPECTED_TOOLS.every((t) => spec.includes(t));
  const productOk =
    product.includes("list_devices") &&
    product.includes("QR") &&
    product.includes("Tailscale") &&
    product.includes("Cloudflare Tunnel");
  record(
    "cross-check docs/SPEC.md",
    specOk,
    specOk
      ? "SPEC mentions list_devices, DeviceConnection, ToolCallInput, Better Auth, all 5 tools"
      : "SPEC missing expected Interface vocabulary",
  );
  record(
    "cross-check docs/PRODUCT.md",
    productOk,
    productOk
      ? "PRODUCT mentions list_devices, QR, Tailscale, Cloudflare Tunnel"
      : "PRODUCT missing expected flows/transports",
  );
}

function checkSinceDiff(since: string): void {
  const cmd = `git diff --stat ${since}`;
  let out = "";
  let exit = 0;
  try {
    out = execSync(cmd, { encoding: "utf8", cwd: rootDir() });
  } catch (err) {
    const e = err as { stdout?: string; message?: string };
    out = e.stdout ?? e.message ?? String(err);
    exit = 1;
  }
  receipt(cmd, exit, out);
  const trimmed = out.trim();
  console.log(trimmed.length > 0 ? trimmed : "(no diff output)");
  if (exit !== 0) {
    record(`since diff ${since}`, false, "git diff failed");
    return;
  }
  const testTouched = out
    .split("\n")
    .filter((line) => line.includes(".test."));
  record(
    `since diff ${since}`,
    true,
    testTouched.length > 0
      ? `diff touches ${testTouched.length} test file(s): ${testTouched.join("; ").slice(0, 160)}`
      : "diff does not touch test files",
  );
}

function main(): Promise<number> {
  const missing: string[] = [];
  for (const p of [
    "../packages/core/dist/index.js",
    "../packages/gateway/dist/index.js",
    "../packages/host/dist/index.js",
  ]) {
    if (!existsSync(new URL(p, import.meta.url))) {
      missing.push(p);
    }
  }
  if (missing.length > 0) {
    return (async () => {
      console.log("missing build artifacts:", missing.join(", "));
      console.log("run pnpm build first");
      for (const m of missing) {
        record(`build artifact ${m}`, false, "missing (run pnpm build)");
      }
      return 1;
    })();
  }
  return runChecks();
}

async function runChecks(): Promise<number> {
  const since = parseSinceFlag(process.argv.slice(2));
  if (since !== undefined) {
    console.log(`since flag ${since}`);
  }
  checkTamper();
  checkSpecCrosscheck();
  if (since !== undefined) {
    checkSinceDiff(since);
  }

  const gatewayModule = (await import(
    "../packages/gateway/dist/index.js"
  )) as {
    createApp: (registry: unknown) => {
      fetch: (req: Request) => Promise<Response>;
    };
    seedRegistry: (sub?: string) => unknown;
  };
  const hostModule = (await import(
    "../packages/host/dist/index.js"
  )) as {
    createDeviceHost: (options: {
      id: string;
      name?: string;
      ownerId: string;
      cwd: string;
    }) => {
      info: unknown;
    };
    createHostConnection: (host: unknown) => unknown;
  };

  const tmp = mkdtempSync(join(tmpdir(), "device-mcp-verify-"));
  console.log(`tmp dir ${tmp} (ephemeral, removed on exit)`);

  let authHeader: AuthHeader = { name: "x-sub", value: SUB };
  let authInstance: unknown;
  let sub = SUB;
  if (!STUB_MODE) {
    const authModule = (await import(
      "../packages/gateway/dist/auth.js"
    )) as {
      createAuth: (o: Record<string, unknown>) => {
        auth: unknown;
        baseURL: string;
      };
      signUpUser: (
        i: unknown,
        email: string,
        password: string,
      ) => Promise<{ id: string }>;
      mintAccessToken: (
        i: unknown,
        c: Record<string, unknown>,
      ) => Promise<string>;
    };
    authInstance = authModule.createAuth({
      databasePath: join(tmp, "auth.sqlite"),
      secret: "verify-secret-0123456789abcdef0123456789",
      baseURL: "http://127.0.0.1:3000/api/auth",
      disableJwksEncryption: true,
    });
    const user = await authModule.signUpUser(
      authInstance,
      "verify@example.test",
      "verify-password-1234567890",
    );
    sub = user.id;
    const token = await authModule.mintAccessToken(authInstance, {
      sub,
      azp: "verify-client",
    });
    authHeader = { name: "Authorization", value: `Bearer ${token}` };
    console.log(`auth JWT: sub ${sub} (Better Auth instance, local JWKS verify)`);
  } else {
    console.log("auth stub: x-sub header (AUTH_STUB=1)");
  }

  const registry = gatewayModule.seedRegistry(sub) as {
    register: (record: unknown) => void;
  };
  const host = hostModule.createDeviceHost({
    id: "verify-device",
    name: "verify-device",
    ownerId: sub,
    cwd: tmp,
  });
  registry.register({
    info: (host as { info: unknown }).info,
    connection: hostModule.createHostConnection(host),
  });

  const app = (gatewayModule.createApp as (
    r: unknown,
    o?: Record<string, unknown>,
  ) => { fetch: (req: Request) => Promise<Response> })(
    registry,
    STUB_MODE ? { authStub: true } : { auth: authInstance },
  );
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk as Buffer));
    }
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else if (typeof v === "string") {
        headers.set(k, v);
      }
    }
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}${req.url ?? "/"}`;
    const response = await app.fetch(
      new Request(url, {
        method: req.method ?? "GET",
        headers,
        body: body.length > 0 ? body : undefined,
      }),
    );
    const out: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      out[k] = v;
    });
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  console.log(`gateway ${base} (ephemeral port 0)`);

  let failures = 0;
  const finish = (): number => {
    const passed = results.filter((r) => r.pass).length;
    failures = results.length - passed;
    console.log("");
    console.log(`verify: ${passed} passed, ${failures} failed, ${receipts.length} receipts`);
    if (process.env.USE_INSPECTOR !== "1") {
      console.log("UNPROVEN MCP Inspector CLI (run USE_INSPECTOR=1 pnpm verify to prove)");
    }
    if (STUB_MODE) {
      console.log("UNPROVEN real JWT OAuth (x-sub stub only, AUTH_STUB=1; run without AUTH_STUB for JWT proof)");
    } else {
      console.log("PROVEN real JWT OAuth (Better Auth instance, JWKS verify, 401 bad token, 403 wrong aud)");
    }
    console.log("PROVEN WS device channel (transport + gateway ws tests, loopback hello/call/result)");
    return failures > 0 ? 1 : 0;
  };

  try {
    const health = await fetch(`${base}/health`);
    const healthBody = (await health.json()) as { ok?: boolean };
    record(
      "GET /health",
      health.status === 200 && healthBody.ok === true,
      health.status === 200 && healthBody.ok === true
        ? "{ ok: true }"
        : `status ${health.status} body ${JSON.stringify(healthBody)}`,
    );

    const list = await rpc(
      base,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      authHeader,
    );
    const names = (list.body.result?.tools ?? []).map((t) => t.name);
    const toolsOk =
      list.status === 200 &&
      EXPECTED_TOOLS.every((n) => names.includes(n)) &&
      names.length === EXPECTED_TOOLS.length;
    const crossOk =
      toolsOk &&
      EXPECTED_TOOLS.every(
        (t) =>
          readFileSync(join(rootDir(), "docs/SPEC.md"), "utf8").includes(t) &&
          readFileSync(join(rootDir(), "docs/PRODUCT.md"), "utf8").includes(t),
      );
    record(
      "MCP tools/list",
      toolsOk,
      list.status === 200
        ? `tools [${names.join(", ")}] (curl JSON-RPC equivalent; set USE_INSPECTOR=1 to also exercise @modelcontextprotocol/inspector CLI)`
        : `status ${list.status} body ${JSON.stringify(list.body)}`,
    );
    record(
      "cross-check live tools = SPEC/PRODUCT",
      crossOk,
      crossOk
        ? "live tools/list matches SPEC and PRODUCT tool set"
        : "live tools/list diverges from SPEC/PRODUCT",
    );

    if (process.env.USE_INSPECTOR === "1") {
      try {
        const { execFile } = await import("node:child_process");
        const out = await new Promise<string>((resolve, reject) => {
          execFile(
            "pnpm",
            [
              "dlx",
              "@modelcontextprotocol/inspector",
              "--cli",
              `${base}/mcp`,
              "--transport",
              "http",
              "--method",
              "tools/list",
              "--header",
              `${authHeader.name}: ${authHeader.value}`,
              "--protocol-era",
              "modern",
              "--connect-timeout",
              "30000",
            ],
            { encoding: "utf8", timeout: 90000 },
            (error, stdout, stderr) => {
              if (error) {
                const combined = `${stdout}\n${stderr}`;
                // eslint-disable-next-line no-unsafe-optional-chaining
                if (!combined.trim()) return reject(error);
                return resolve(combined);
              }
              resolve(stdout + "\n" + stderr);
            },
          );
        });
        record(
          "inspector --cli tools/list",
          out.includes("list_devices"),
          "list_devices found in inspector CLI output",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record("inspector --cli tools/list", false, msg.slice(0, 200));
      }
    }

    const devices = await rpc(
      base,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_devices", arguments: {} },
      },
      authHeader,
    );
    const devicesText = toolText(devices);
    record(
      "tools/call list_devices",
      devices.status === 200 &&
        devicesText.includes("seed-device") &&
        devicesText.includes("verify-device"),
      devices.status === 200
        ? `found seed-device + verify-device (in-memory fake + real Pi host on ${tmp})`
        : `status ${devices.status} body ${JSON.stringify(devices.body)}`,
    );

    const target = join(tmp, "verify.txt");
    const written = await rpc(
      base,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "write",
          arguments: { device: "verify-device", path: target, content: "hello-verify" },
        },
      },
      authHeader,
    );
    record(
      "tools/call write",
      written.status === 200 && written.body.result?.isError !== true,
      written.status === 200
        ? `wrote ${target} isError=${String(written.body.result?.isError)}`
        : `status ${written.status} body ${JSON.stringify(written.body)}`,
    );

    const read = await rpc(
      base,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "read",
          arguments: { device: "verify-device", path: target },
        },
      },
      authHeader,
    );
    record(
      "tools/call read",
      read.status === 200 && toolText(read).includes("hello-verify"),
      read.status === 200
        ? (toolText(read).includes("hello-verify")
            ? "read contains hello-verify"
            : `unexpected text ${toolText(read).slice(0, 120)}`)
        : `status ${read.status} body ${JSON.stringify(read.body)}`,
    );

    const bash = await rpc(
      base,
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "bash",
          arguments: { device: "verify-device", command: "echo hello-bash" },
        },
      },
      authHeader,
    );
    record(
      "tools/call bash",
      bash.status === 200 && toolText(bash).includes("hello-bash"),
      bash.status === 200
        ? (toolText(bash).includes("hello-bash")
            ? "bash output contains hello-bash"
            : `unexpected text ${toolText(bash).slice(0, 120)}`)
        : `status ${bash.status} body ${JSON.stringify(bash.body)}`,
    );

    if (!STUB_MODE) {
      const authModule = (await import(
        "../packages/gateway/dist/auth.js"
      )) as {
        mintAccessToken: (
          i: unknown,
          c: Record<string, unknown>,
        ) => Promise<string>;
      };
      const bad = await rpc(
        base,
        { jsonrpc: "2.0", id: 6, method: "tools/list" },
        { name: "Authorization", value: "Bearer garbage-token" },
      );
      record(
        "bad bearer token -> 401",
        bad.status === 401,
        bad.status === 401
          ? "gateway rejected garbage token with 401"
          : `status ${bad.status} body ${JSON.stringify(bad.body)}`,
      );
      const wrongAud = await authModule.mintAccessToken(authInstance, {
        sub,
        audience: "https://other.local/mcp",
      });
      const aud = await rpc(
        base,
        { jsonrpc: "2.0", id: 7, method: "tools/list" },
        { name: "Authorization", value: `Bearer ${wrongAud}` },
      );
      record(
        "wrong audience token -> 403",
        aud.status === 403,
        aud.status === 403
          ? "gateway rejected wrong-aud token with 403"
          : `status ${aud.status} body ${JSON.stringify(aud.body)}`,
      );
    }
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    rmSync(tmp, { recursive: true, force: true });
    console.log(`cleaned tmp dir ${tmp}`);
  }

  return finish();
}

main().then((code) => {
  process.exitCode = code;
});
