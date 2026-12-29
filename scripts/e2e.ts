import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";

const targetSchema = z.enum(["local", "prod"]);
const gatewayUrlSchema = z.string().refine((value) => {
  const url = URL.parse(value);
  return (url?.protocol === "https:" || url?.protocol === "http:") &&
    !url.username && !url.password && !/[?#]/.test(value);
});
const sessionSchema = z.object({ token: z.string() });
const credentialsSchema = z.object({ email: z.string(), password: z.string() });
const accountSchema = z.looseObject({ mcp_client_id: z.string().optional().catch(undefined) });
const clientRegistrationSchema = z.object({ client_id: z.string() });
const pendingClaimSchema = z.object({ status: z.literal("pending") });
const approvedClaimSchema = z.object({ success: z.literal(true) });
const redirectSchema = z.object({ url: z.string() });
const accessTokenSchema = z.object({ access_token: z.string() });
const probeSchema = z.object({ status: z.literal("ready") });
const toolsSchema = z.object({ tools: z.array(z.object({ name: z.string() })).nullish() });
const contentSchema = z.object({ content: z.array(z.looseObject({ type: z.string() })).nullish() });
const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() });
const devicesSchema = z.object({
  devices: z.array(z.object({
    id: z.string(),
    name: z.string(),
    online: z.boolean(),
    namespace: z.string().nullable(),
  })),
});
const statusSchema = z.object({
  registered: z.boolean(),
  connected: z.boolean(),
  deviceId: z.string().nullable(),
});
const cookiesSchema = z.record(z.string(), z.unknown());
const cookiePairSchema = z.tuple([
  z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/),
  z.string().refine((value) => {
    const octets = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
    return /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/.test(octets) && value !== '"';
  }),
]);

interface StepRecord {
  name: string;
  status: "pass" | "fail";
  detail?: string;
}

interface TestReport {
  status: "pass" | "fail";
  target: string;
  baseUrl: string;
  deviceId?: string;
  durationMs: number;
  steps: StepRecord[];
  error?: string;
}

class CookieJar {
  private cookies = new Map<string, string>();

  load(raw: string) {
    try {
      const parsed = validate(cookiesSchema, JSON.parse(raw), "Invalid saved cookies");
      for (const entry of Object.entries(parsed)) this.setCookie(entry);
    } catch {}
  }

  dump(): string {
    return JSON.stringify(Object.fromEntries(this.cookies), null, 2);
  }

  record(setCookies: string[]) {
    for (const header of setCookies) {
      const parts = header.split(";")[0]?.trim();
      if (!parts) continue;
      const idx = parts.indexOf("=");
      if (idx > 0) {
        this.setCookie([parts.slice(0, idx), parts.slice(idx + 1)]);
      }
    }
  }

  private setCookie(entry: unknown) {
    const parsed = cookiePairSchema.safeParse(entry);
    if (parsed.success) this.cookies.set(...parsed.data);
  }

  header(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

function resolveGatewayUrl(target: z.infer<typeof targetSchema>, explicitUrl?: string): string {
  const configured = explicitUrl || process.env.GATEWAY_URL;
  if (configured) {
    return validate(
      gatewayUrlSchema,
      configured,
      "Gateway URL must use HTTP or HTTPS without credentials, a query, or a fragment",
    ).replace(/\/+$/, "");
  }
  if (target === "prod") return "https://device-mcp-gateway.jounaidayoub1.workers.dev";
  return "http://localhost:8787";
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function validate<S extends z.ZodType>(schema: S, input: unknown, message: string): z.output<S> {
  const result = schema.safeParse(input);
  requireCondition(result.success, message);
  return result.data;
}

function decodeJson(text: string, message: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(message);
  }
}

function validateResponse<S extends z.ZodType>(
  schema: S,
  response: { status: number; body: unknown },
  status: number,
  operation: string,
): z.output<S> {
  const message = `${operation} failed: HTTP ${response.status}`;
  requireCondition(response.status === status, message);
  return validate(schema, response.body, message);
}

async function requestJson(
  url: string,
  options: {
    method: string;
    headers?: Record<string, string>;
    body?: unknown;
    jar?: CookieJar;
    redirect?: "manual" | "follow";
  },
): Promise<{ status: number; headers: Headers; body: unknown }> {
  const headers = new Headers(options.headers);
  const cookieHeader = options.jar?.header();
  if (cookieHeader) headers.set("Cookie", cookieHeader);
  let payload: BodyInit | undefined;
  if (options.body !== undefined) {
    if (typeof options.body === "string" || options.body instanceof URLSearchParams) {
      payload = options.body;
    } else {
      payload = JSON.stringify(options.body);
    }
  }
  const response = await fetch(url, {
    method: options.method,
    headers,
    body: payload,
    redirect: options.redirect ?? "follow",
  });
  if (options.jar) {
    options.jar.record(response.headers.getSetCookie());
  }
  const text = await response.text();
  let parsed: unknown = text;
  try {
      parsed = text ? JSON.parse(text) : null;
  } catch {}
  return { status: response.status, headers: response.headers, body: parsed };
}

function runMcpjam(args: string[], cwd: string): unknown {
  const result = spawnSync(
    "pnpm",
    [
      "dlx",
      "@mcpjam/cli",
      "--no-telemetry",
      "--quiet",
      "--format",
      "json",
      "--timeout",
      "60000",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      timeout: 90000,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const err = (result.stderr || result.stdout || "").slice(0, 1000);
    throw new Error(`MCPJam ${args.slice(0, 2).join(" ")} failed: ${err}`);
  }
  return decodeJson(result.stdout, `MCPJam ${args.slice(0, 2).join(" ")} returned invalid JSON`);
}

async function waitForProcessExit(
  proc: ChildProcess,
  timeoutMs: number,
): Promise<number | null> {
  if (proc.exitCode !== null) return proc.exitCode;
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.removeListener("exit", onExit);
      reject(new Error(`Timed out waiting for process ${proc.pid ?? "unknown"} to exit`));
    }, timeoutMs);
    function onExit(code: number | null) {
      clearTimeout(timer);
      resolve(code);
    }
    proc.once("exit", onExit);
  });
}

async function stopProcess(proc: ChildProcess, timeoutMs = 5000): Promise<number | null> {
  if (proc.exitCode !== null) return proc.exitCode;
  proc.kill("SIGTERM");
  try {
    return await waitForProcessExit(proc, timeoutMs);
  } catch {
    if (proc.exitCode === null) proc.kill("SIGKILL");
    return proc.exitCode;
  }
}

function listToolsViaMcpjam(authArgs: string[], cwd: string): string[] {
  const listed = validate(toolsSchema, runMcpjam(["tools", "list", ...authArgs], cwd), "Invalid MCPJam tool list");
  return (listed.tools ?? []).map((t) => t.name).sort();
}

function callCodeModeViaMcpjam(
  authArgs: string[],
  cwd: string,
  code: string,
): string {
  const output = runMcpjam(
    [
      "tools",
      "call",
      ...authArgs,
      "--tool-name",
      "codemode",
      "--tool-args",
      JSON.stringify({ code }),
      "--expect-success",
      "--validate-response",
    ],
    cwd,
  );
  const message = "Invalid MCPJam Code Mode content";
  const call = validate(contentSchema, output, message);
  const textBlock = call.content?.find((block) => block.type === "text");
  return textBlock === undefined ? "" : validate(textBlockSchema, textBlock, message).text.trim();
}

function listDevicesViaMcpjam(
  authArgs: string[],
  cwd: string,
) {
  const text = callCodeModeViaMcpjam(
    authArgs,
    cwd,
    "return await tools.list_devices();",
  );
  const message = "Invalid Code Mode device list";
  const parsed = validate(devicesSchema, decodeJson(text, message), message);
  return parsed.devices;
}

function callReadFileViaMcpjam(
  authArgs: string[],
  cwd: string,
  namespace: string,
  filePath: string,
): string {
  return callCodeModeViaMcpjam(
    authArgs,
    cwd,
    `return await tools[${JSON.stringify(namespace)}].read({ path: ${JSON.stringify(filePath)} });`,
  );
}

function callBashViaMcpjam(
  authArgs: string[],
  cwd: string,
  namespace: string,
  command: string,
): string {
  return callCodeModeViaMcpjam(
    authArgs,
    cwd,
    `return await tools[${JSON.stringify(namespace)}].bash({ command: ${JSON.stringify(command)} });`,
  );
}

async function waitForCliOutput(
  proc: ChildProcess,
  logPath: string,
  pattern: RegExp,
  timeoutMs: number,
): Promise<RegExpMatchArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, "utf8")
      : "";
    const match = text.match(pattern);
    if (match) return match;
    if (proc.exitCode !== null) {
      throw new Error(`CLI exited early with code ${proc.exitCode}: ${text.slice(-1200)}`);
    }
    await sleep(200);
  }
  const text = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, "utf8")
    : "";
  throw new Error(`Timed out waiting for CLI output: ${text.slice(-1200)}`);
}

async function main() {
  const startTime = Date.now();
  const { values } = parseArgs({
    options: {
      target: { type: "string", default: "local" },
      "gateway-url": { type: "string" },
      home: { type: "string", default: "/tmp/device-mcp-e2e" },
      "create-user": { type: "boolean", default: false },
      email: { type: "string" },
      password: { type: "string" },
      "device-name": { type: "string", default: "e2e-host" },
      clean: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`Usage: node scripts/e2e.ts [options]

Options:
  --target <local|prod>        Target environment (default: local)
  --gateway-url <url>          Explicit gateway URL override
  --home <dir>                 Working directory for test credentials (default: /tmp/device-mcp-e2e)
  --create-user                Force creation of a new test user account
  --email <email>              Test user email (or DEVICE_MCP_TEST_EMAIL)
  --password <password>        Test user password (or DEVICE_MCP_TEST_PASSWORD)
  --device-name <name>         Host device name (default: e2e-host)
  --clean                      Delete existing credentials in home directory before running
  --json                       Output structured test results as JSON
  -h, --help                   Show this help message`);
    process.exit(0);
  }

  const isJson = values.json;
  const target = validate(targetSchema, values.target, "--target must be local or prod");
  const baseUrl = resolveGatewayUrl(target, values["gateway-url"]);
  const home = path.resolve(values.home);
  const deviceName = values["device-name"];
  const createUser = values["create-user"];

  const repoRoot = path.resolve(import.meta.dirname, "..");
  const cliDist = path.join(repoRoot, "packages/cli/dist/index.js");
  const binary = process.env.DEVICE_MCP_E2E_BINARY?.trim();
  const cliExecutable = binary ? path.resolve(binary) : process.execPath;
  const cliPrefix = binary ? [] : [cliDist];

  if (!binary && !fs.existsSync(cliDist)) {
    const build = spawnSync("pnpm", ["--filter", "@device-mcp/cli...", "build"], {
      cwd: repoRoot,
      stdio: isJson ? "ignore" : "inherit",
    });
    requireCondition(build.status === 0, "CLI build failed");
  }

  if (values.clean && fs.existsSync(home)) {
    fs.rmSync(home, { recursive: true, force: true });
  }

  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);

  const accountPath = path.join(home, "account.json");
  const cookiesPath = path.join(home, "cookies.json");
  const clientPath = path.join(home, "mcp-credentials.json");
  const safeHost = deviceName.replace(/[^A-Za-z0-9_.-]/g, "_");
  const hostHome = path.join(home, "hosts", safeHost);
  const configHome = path.join(hostHome, "config", "device-mcp");
  fs.mkdirSync(configHome, { recursive: true, mode: 0o700 });

  const jar = new CookieJar();
  if (fs.existsSync(cookiesPath)) {
    jar.load(fs.readFileSync(cookiesPath, "utf8"));
  }

  const steps: StepRecord[] = [];
  function logStep(name: string, detail?: string) {
    steps.push({ name, status: "pass", detail });
    if (!isJson) {
      console.log(`PASS ${name}${detail ? ": " + detail : ""}`);
    }
  }

  const spawnedProcs: ChildProcess[] = [];
  const openLogFds: number[] = [];
  let registeredDeviceId: string | undefined;
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "dmcp-e2e-"));
  const cliEnv = {
    ...process.env,
    GATEWAY_URL: baseUrl,
    DEVICE_MCP_CONFIG_DIR: configHome,
    DEVICE_MCP_RUNTIME_DIR: runtimeDir,
    DEVICE_MCP_CWD: repoRoot,
  };
  const cliCwd = binary ? path.dirname(runtimeDir) : repoRoot;

  function spawnHost(logPath: string): ChildProcess {
    const fd = fs.openSync(logPath, "w", 0o600);
    openLogFds.push(fd);
    const proc = spawn(cliExecutable, [...cliPrefix, "run", "--name", deviceName], {
      cwd: cliCwd,
      env: cliEnv,
      stdio: ["ignore", fd, fd],
    });
    spawnedProcs.push(proc);
    return proc;
  }

  function command(...args: string[]): string {
    const result = spawnSync(cliExecutable, [...cliPrefix, ...args], {
      cwd: cliCwd,
      env: cliEnv,
      encoding: "utf8",
      timeout: 20_000,
    });
    requireCondition(result.status === 0, `CLI ${args[0]} failed: ${result.stderr?.trim()}`);
    return result.stdout;
  }

  try {
    let sessionToken: string;
    let account: z.infer<typeof accountSchema>;

    if (createUser) {
      requireCondition(!fs.existsSync(accountPath), `Saved account exists at ${accountPath}; use it or specify another --home`);
      const email = values.email ?? process.env.DEVICE_MCP_TEST_EMAIL ?? `e2e-${crypto.randomBytes(6).toString("hex")}@example.com`;
      const password = values.password ?? process.env.DEVICE_MCP_TEST_PASSWORD ?? `E2e-${crypto.randomBytes(16).toString("base64url")}!`;
      const signup = await requestJson(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: { name: "Device MCP Test User", email, password },
        jar,
      });
      sessionToken = validateResponse(sessionSchema, signup, 200, "signup").token;
      account = { email, password };
      fs.writeFileSync(accountPath, JSON.stringify(account, null, 2) + "\n", { mode: 0o600 });
      logStep("created one reusable test account", `saved credentials: ${accountPath}`);
    } else {
      if (fs.existsSync(accountPath)) {
        const message = "Invalid saved account";
        account = validate(accountSchema, decodeJson(fs.readFileSync(accountPath, "utf8"), message), message);
      } else {
        const email = values.email ?? process.env.DEVICE_MCP_TEST_EMAIL;
        const password = values.password ?? process.env.DEVICE_MCP_TEST_PASSWORD;
        requireCondition(
          email && password,
          `No saved account at ${accountPath}; use --create-user or set DEVICE_MCP_TEST_EMAIL and DEVICE_MCP_TEST_PASSWORD`,
        );
        account = { email, password };
        fs.writeFileSync(accountPath, JSON.stringify(account, null, 2) + "\n", { mode: 0o600 });
      }
      const credentials = validate(credentialsSchema, {
        email: values.email ?? account.email,
        password: values.password ?? account.password,
      }, "Saved account must provide an email and password");
      const signin = await requestJson(`${baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: credentials,
        jar,
      });
      sessionToken = validateResponse(sessionSchema, signin, 200, "sign-in").token;
      logStep("signed into saved test account");
    }

    fs.writeFileSync(cookiesPath, jar.dump() + "\n", { mode: 0o600 });

    let clientId = account.mcp_client_id;
    if (!clientId) {
      const dcr = await requestJson(`${baseUrl}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: {
          client_name: "Device MCP E2E",
          application_type: "native",
          redirect_uris: [`${baseUrl}/e2e-callback`],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          scope: "openid profile email offline_access",
        },
      });
      clientId = validateResponse(clientRegistrationSchema, dcr, 201, "DCR").client_id;
      account.mcp_client_id = clientId;
      fs.writeFileSync(accountPath, JSON.stringify(account, null, 2) + "\n", { mode: 0o600 });
      logStep("OAuth client registration; client ID saved");
    } else {
      logStep("reused saved OAuth client");
    }

    const cliLog = path.join(hostHome, "cli-1.log");
    const cliProc = spawnHost(cliLog);

    const match = await waitForCliOutput(
      cliProc,
      cliLog,
      /enter user code ([A-Z0-9]+)|connected as ([0-9a-f-]+)/,
      20000,
    );

    const userCode = match[1];
    let deviceId = match[2];

    if (userCode) {
      const claim = await requestJson(
        `${baseUrl}/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
        {
          method: "GET",
          headers: { Origin: baseUrl, Authorization: `Bearer ${sessionToken}` },
          jar,
        },
      );
      validateResponse(pendingClaimSchema, claim, 200, "device claim");
      const approve = await requestJson(`${baseUrl}/api/auth/device/approve`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: { userCode },
        jar,
      });
      validateResponse(approvedClaimSchema, approve, 200, "device approval");
      const connectedMatch = await waitForCliOutput(
        cliProc,
        cliLog,
        /connected as ([0-9a-f-]+)/,
        60000,
      );
      deviceId = connectedMatch[1];
    }

    requireCondition(deviceId, "CLI did not connect");
    registeredDeviceId = deviceId;
    logStep(`CLI connected device ${deviceId}`, `credentials persist under ${configHome}`);

    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const authQuery = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: `${baseUrl}/e2e-callback`,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "openid profile email offline_access",
      resource: `${baseUrl}/mcp`,
      state: crypto.randomBytes(16).toString("base64url"),
    });

    const authorize = await requestJson(
      `${baseUrl}/api/auth/oauth2/authorize?${authQuery.toString()}`,
      {
        method: "GET",
        headers: { Origin: baseUrl },
        jar,
        redirect: "manual",
      },
    );

    const authorizeError = `OAuth authorize failed: HTTP ${authorize.status}`;
    requireCondition(authorize.status === 200 || authorize.status === 302, authorizeError);
    const location = authorize.headers.get("location") || validate(redirectSchema, authorize.body, authorizeError).url;

    const authLocationUrl = new URL(location, baseUrl);
    let code = authLocationUrl.searchParams.get("code");
    if (!code) {
      const oauthQueryString = authLocationUrl.search.replace(/^\?/, "");
      requireCondition(Boolean(oauthQueryString), "OAuth authorize returned no consent query");
      const consent = await requestJson(`${baseUrl}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: { accept: true, oauth_query: oauthQueryString },
        jar,
      });
      const consentData = validateResponse(redirectSchema, consent, 200, "OAuth consent");
      const consentUrl = new URL(consentData.url, baseUrl);
      code = consentUrl.searchParams.get("code");
      logStep("OAuth consent");
    } else {
      logStep("existing OAuth consent reused");
    }

    requireCondition(code, "OAuth consent returned no code");

    const tokenParams = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: `${baseUrl}/e2e-callback`,
      code,
      code_verifier: verifier,
      resource: `${baseUrl}/mcp`,
    });

    const tokenResp = await requestJson(`${baseUrl}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenParams.toString(),
    });
    const tokenData = validateResponse(accessTokenSchema, tokenResp, 200, "token exchange");

    fs.writeFileSync(
      clientPath,
      JSON.stringify(
        {
          version: 1,
          serverUrl: `${baseUrl}/mcp`,
          accessToken: tokenData.access_token,
          tokenType: "Bearer",
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          protocolVersion: "2025-11-25",
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    logStep("OAuth PKCE; refreshed MCP credentials", clientPath);

    const authArgs = ["--url", `${baseUrl}/mcp`, "--credentials-file", clientPath];
    const expectedTools = ["codemode"];
    const hostReadPath = path.join(repoRoot, "packages/cli/package.json");
    const hostReadDisplayPath = path.relative(repoRoot, hostReadPath);
    const expectedReadContent = fs.readFileSync(hostReadPath, "utf8").trim();

    validate(probeSchema, runMcpjam(["server", "probe", ...authArgs], repoRoot), "MCPJam probe was not ready");
    logStep("MCPJam initialize/probe");

    const toolNames = listToolsViaMcpjam(authArgs, repoRoot);
    requireCondition(
      JSON.stringify(toolNames) === JSON.stringify(expectedTools),
      `unexpected online tools: ${toolNames.join(", ")}`,
    );
    logStep("online tools/list", toolNames.join(", "));

    const devices = listDevicesViaMcpjam(authArgs, repoRoot);
    const activeDevice = devices.find((d) => d.id === deviceId && d.online);
    requireCondition(
      activeDevice?.namespace,
      "device was not online with a namespace",
    );
    const namespace = activeDevice.namespace;
    logStep("codemode tools.list_devices reports online", namespace);

    const readText = callReadFileViaMcpjam(authArgs, repoRoot, namespace, hostReadPath);
    requireCondition(readText === expectedReadContent, "real host read did not match");
    logStep("codemode read repository file", `${hostReadDisplayPath} (${readText.length} chars)`);

    const initialMarker = `e2e-initial-${crypto.randomBytes(4).toString("hex")}`;
    const initialBash = callBashViaMcpjam(authArgs, repoRoot, namespace, `printf %s ${initialMarker}`);
    requireCondition(initialBash.includes(initialMarker), `bash output mismatch: ${initialBash}`);
    logStep("codemode bash execution on initial host", initialMarker);

    const cliLog2 = path.join(hostHome, "cli-2.log");
    const cliProc2 = spawnHost(cliLog2);
    const competingExitCode = await waitForProcessExit(cliProc2, 10000);
    requireCondition(
      competingExitCode === 1 && /already running/.test(fs.readFileSync(cliLog2, "utf8")),
      `competing daemon was not rejected (exit ${String(competingExitCode)})`,
    );
    requireCondition(
      cliProc.exitCode === null,
      `existing daemon exited unexpectedly with code ${String(cliProc.exitCode)}`,
    );
    logStep("competing daemon rejected", "first daemon remains active");

    const devicesAfterReplace = listDevicesViaMcpjam(authArgs, repoRoot);
    const replacedDevice = devicesAfterReplace.find((d) => d.id === deviceId && d.online);
    requireCondition(
      replacedDevice?.namespace,
      "device was not online after competing daemon was rejected",
    );
    const replacedMarker = `e2e-replaced-${crypto.randomBytes(4).toString("hex")}`;
    const replacedBash = callBashViaMcpjam(
      authArgs,
      repoRoot,
      replacedDevice.namespace,
      `printf %s ${replacedMarker}`,
    );
    requireCondition(
      replacedBash.includes(replacedMarker),
      `bash output after replacement mismatch: ${replacedBash}`,
    );
    const readAfterReplace = callReadFileViaMcpjam(
      authArgs,
      repoRoot,
      replacedDevice.namespace,
      hostReadPath,
    );
    requireCondition(
      readAfterReplace === expectedReadContent,
      "read after host replacement did not match",
    );
    logStep("codemode execution on the original daemon", replacedMarker);

    const firstHostExitCode = await stopProcess(cliProc, 10000);
    requireCondition(
      firstHostExitCode === 0,
      `expected clean SIGTERM exit code 0, got ${String(firstHostExitCode)}`,
    );

    const devicesOffline = listDevicesViaMcpjam(authArgs, repoRoot);
    requireCondition(
      devicesOffline.some((d) => d.id === deviceId && !d.online && d.namespace === null),
      "device did not go offline after SIGTERM",
    );
    const toolNamesOffline = listToolsViaMcpjam(authArgs, repoRoot);
    requireCondition(
      JSON.stringify(toolNamesOffline) === JSON.stringify(expectedTools),
      `offline tools/list did not keep codemode: ${toolNamesOffline.join(", ")}`,
    );
    logStep("clean disconnect", "device offline; codemode remains exposed");

    command("start");
    const statusError = "Invalid CLI status";
    const connectDeadline = Date.now() + 20_000;
    for (;;) {
      const status = validate(statusSchema, decodeJson(command("status", "--json"), statusError), statusError);
      if (status.connected && status.deviceId === deviceId) break;
      requireCondition(Date.now() < connectDeadline, "background daemon did not reconnect");
      await sleep(150);
    }

    const devicesReconnected = listDevicesViaMcpjam(authArgs, repoRoot);
    const reconnectedDevice = devicesReconnected.find((d) => d.id === deviceId && d.online);
    requireCondition(
      reconnectedDevice?.namespace,
      "device did not report online after reconnect",
    );
    const toolNamesReconnected = listToolsViaMcpjam(authArgs, repoRoot);
    requireCondition(
      JSON.stringify(toolNamesReconnected) === JSON.stringify(expectedTools),
      `reconnected tools/list mismatch: ${toolNamesReconnected.join(", ")}`,
    );
    const reconnectedMarker = `e2e-reconnected-${crypto.randomBytes(4).toString("hex")}`;
    const reconnectedBash = callBashViaMcpjam(
      authArgs,
      repoRoot,
      reconnectedDevice.namespace,
      `printf %s ${reconnectedMarker}`,
    );
    requireCondition(
      reconnectedBash.includes(reconnectedMarker),
      `bash output after reconnect mismatch: ${reconnectedBash}`,
    );
    const readAfterReconnect = callReadFileViaMcpjam(
      authArgs,
      repoRoot,
      reconnectedDevice.namespace,
      hostReadPath,
    );
    requireCondition(
      readAfterReconnect === expectedReadContent,
      "read after reconnect did not match",
    );
    logStep("clean reconnect recovery", reconnectedMarker);

    command("stop");

    const devicesAfter = listDevicesViaMcpjam(authArgs, repoRoot);
    requireCondition(
      devicesAfter.some((d) => d.id === deviceId && !d.online && d.namespace === null),
      "device did not go offline on final shutdown",
    );

    const toolNamesAfter = listToolsViaMcpjam(authArgs, repoRoot);
    requireCondition(
      JSON.stringify(toolNamesAfter) === JSON.stringify(expectedTools),
      `offline tools/list did not keep codemode on final shutdown: ${toolNamesAfter.join(", ")}`,
    );
    logStep("final shutdown", "device offline; codemode remains exposed");

    if (binary && target === "local") {
      command("logout");
      const loggedOut = validate(statusSchema, decodeJson(command("status", "--json"), statusError), statusError);
      requireCondition(!loggedOut.registered && !loggedOut.connected, "packaged daemon kept logged-out registration");
      requireCondition(!listDevicesViaMcpjam(authArgs, repoRoot).some((device) => device.id === deviceId), "packaged logout did not revoke the device");
      command("stop");
      logStep("packaged logout revoked the device");
    }

    const durationMs = Date.now() - startTime;
    if (isJson) {
      const report: TestReport = {
        status: "pass",
        target,
        baseUrl,
        deviceId: registeredDeviceId,
        durationMs,
        steps,
      };
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Saved test state retained at ${home}; remove that directory to discard credentials.`);
    }
  } catch (error) {
    try { command("stop"); } catch {}
    for (const proc of spawnedProcs) {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGKILL");
      }
    }
    const durationMs = Date.now() - startTime;
    const errorMsg = error instanceof Error ? error.message : String(error);
    if (isJson) {
      const report: TestReport = {
        status: "fail",
        target,
        baseUrl,
        deviceId: registeredDeviceId,
        durationMs,
        steps,
        error: errorMsg,
      };
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.error(`FAIL: ${errorMsg}`);
    }
    process.exitCode = 1;
  } finally {
    for (const fd of openLogFds) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
