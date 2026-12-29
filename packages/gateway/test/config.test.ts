import { describe, expect, it } from "vitest";
import { googleProviderConfig, publicGatewayUrl } from "../src/auth.js";
import {
  DEFAULT_DEVICE_CALL_TIMEOUT_MS,
  DEFAULT_ONLINE_PROBE_TIMEOUT_MS,
  DEFAULT_SOCKET_STALE_THRESHOLD_MS,
  DEFAULT_TOKEN_BUDGET,
  GatewayConfigError,
  parseBooleanEnv,
  parsePositiveIntEnv,
  readGatewayConfig,
  type Env,
} from "../src/env.js";
import {
  buildTools,
  resolveDevice,
  type Device,
  type UserDevices,
} from "../src/mcp/index.js";

function envWith(values: Record<string, string | undefined>): Env {
  return values as unknown as Env;
}

function makeDevices(): UserDevices {
  const device: Device = {
    id: "dev-1",
    name: "workstation",
    platform: "linux",
    online: true,
    tools: [
      {
        name: "ping",
        description: "Ping device",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    async call() {
      return { content: [{ type: "text", text: "pong" }] };
    },
  };
  return {
    list: () => [device],
    resolve: (identifier) => resolveDevice([device], identifier),
  };
}

describe("gateway runtime env", () => {
  it("enables Google only when both credentials are configured and requests identity scopes only", () => {
    expect(googleProviderConfig(envWith({}))).toEqual({});
    expect(googleProviderConfig(envWith({ GOOGLE_CLIENT_ID: "id" }))).toEqual({});
    expect(googleProviderConfig(envWith({ GOOGLE_CLIENT_SECRET: "secret" }))).toEqual({});
    expect(
      googleProviderConfig(
        envWith({
          GOOGLE_CLIENT_ID: " id ",
          GOOGLE_CLIENT_SECRET: " secret ",
        }),
      ),
    ).toEqual({
      google: {
        clientId: "id",
        clientSecret: "secret",
        scope: ["openid", "email", "profile"],
        includeGrantedScopes: false,
      },
    });
  });

  it("uses package and gateway defaults when env vars are unset or empty", () => {
    const defaults = readGatewayConfig(envWith({}));
    expect(defaults).toEqual({
      codemode: {
        timeoutMs: 120_000,
        maxToolCalls: 25,
        maxOutputBytes: 65_536,
        tokenBudget: DEFAULT_TOKEN_BUDGET,
      },
      deviceCallTimeoutMs: DEFAULT_DEVICE_CALL_TIMEOUT_MS,
      socketStaleThresholdMs: DEFAULT_SOCKET_STALE_THRESHOLD_MS,
      onlineProbeTimeoutMs: DEFAULT_ONLINE_PROBE_TIMEOUT_MS,
      catalogNotices: true,
    });
    expect(DEFAULT_DEVICE_CALL_TIMEOUT_MS).toBe(120_000);
    expect(DEFAULT_SOCKET_STALE_THRESHOLD_MS).toBe(75_000);
    expect(DEFAULT_ONLINE_PROBE_TIMEOUT_MS).toBe(1_500);
    expect(DEFAULT_TOKEN_BUDGET).toBe(2_000);
    expect(
      readGatewayConfig(
        envWith({
          CODEMODE_TIMEOUT_MS: "  ",
          GATEWAY_DEVICE_CALL_TIMEOUT_MS: "",
        }),
      ),
    ).toEqual(defaults);
  });

  it("reads every env override", () => {
    const config = readGatewayConfig(
      envWith({
        CODEMODE_TIMEOUT_MS: "5000",
        CODEMODE_MAX_TOOL_CALLS: "7",
        CODEMODE_MAX_OUTPUT_BYTES: "1234",
        CODEMODE_TOKEN_BUDGET: "300",
        GATEWAY_DEVICE_CALL_TIMEOUT_MS: "60000",
        GATEWAY_SOCKET_STALE_THRESHOLD_MS: "90000",
        GATEWAY_ONLINE_PROBE_TIMEOUT_MS: "2500",
        GATEWAY_CATALOG_NOTICES: "false",
      }),
    );
    expect(config).toEqual({
      codemode: {
        timeoutMs: 5000,
        maxToolCalls: 7,
        maxOutputBytes: 1234,
        tokenBudget: 300,
      },
      deviceCallTimeoutMs: 60_000,
      socketStaleThresholdMs: 90_000,
      onlineProbeTimeoutMs: 2500,
      catalogNotices: false,
    });
    expect(
      readGatewayConfig(envWith({ GATEWAY_CATALOG_NOTICES: " TRUE " }))
        .catalogNotices,
    ).toBe(true);
    expect(
      readGatewayConfig(envWith({ GATEWAY_CATALOG_NOTICES: "0" }))
        .catalogNotices,
    ).toBe(false);
    expect(() =>
      readGatewayConfig(envWith({ GATEWAY_CATALOG_NOTICES: "yes" })),
    ).toThrow(GatewayConfigError);
  });

  it("defaults public gateway URL to request origin when unset, blank, or whitespace", () => {
    const origin = "https://gateway.example.test";
    for (const value of [undefined, "", "   ", "\t\n"]) {
      const env = envWith(
        value === undefined ? {} : { PUBLIC_GATEWAY_URL: value },
      );
      expect(publicGatewayUrl(env, origin)).toBe(origin);
    }
  });

  it("trims explicit public gateway URL and strips a trailing slash", () => {
    const origin = "http://localhost:8787";
    expect(
      publicGatewayUrl(
        envWith({ PUBLIC_GATEWAY_URL: "  https://gateway.example.com/  " }),
        origin,
      ),
    ).toBe("https://gateway.example.com");
    expect(
      publicGatewayUrl(
        envWith({ PUBLIC_GATEWAY_URL: "https://gateway.example.com/base" }),
        origin,
      ),
    ).toBe("https://gateway.example.com/base");
    expect(
      publicGatewayUrl(
        envWith({ PUBLIC_GATEWAY_URL: "https://explicit.example" }),
        origin,
      ),
    ).toBe("https://explicit.example");
  });

  it("rejects invalid public gateway URLs", () => {
    for (const value of ["/relative", "file:///tmp", "https://user@example.com", "https://example.com/#fragment"]) {
      expect(() => publicGatewayUrl(envWith({ PUBLIC_GATEWAY_URL: value }), "http://localhost:8787"))
        .toThrow(GatewayConfigError);
    }
  });

  it("derives device call timeout so it never precedes codemode timeout", () => {
    const raised = readGatewayConfig(
      envWith({
        CODEMODE_TIMEOUT_MS: "200000",
        GATEWAY_DEVICE_CALL_TIMEOUT_MS: "100000",
      }),
    );
    expect(raised.codemode.timeoutMs).toBe(200_000);
    expect(raised.deviceCallTimeoutMs).toBe(200_000);

    const explicitHigher = readGatewayConfig(
      envWith({
        CODEMODE_TIMEOUT_MS: "5000",
        GATEWAY_DEVICE_CALL_TIMEOUT_MS: "300000",
      }),
    );
    expect(explicitHigher.deviceCallTimeoutMs).toBe(300_000);

    const defaultDevice = readGatewayConfig(
      envWith({ CODEMODE_TIMEOUT_MS: "200000" }),
    );
    expect(defaultDevice.deviceCallTimeoutMs).toBe(200_000);
  });

  it("rejects invalid positive integer env values", () => {
    for (const invalid of ["0", "-1", "1.5", "abc", "10ms", "Infinity"]) {
      expect(() =>
        readGatewayConfig(envWith({ CODEMODE_TIMEOUT_MS: invalid })),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(envWith({ CODEMODE_MAX_TOOL_CALLS: invalid })),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(envWith({ CODEMODE_MAX_OUTPUT_BYTES: invalid })),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(envWith({ CODEMODE_TOKEN_BUDGET: invalid })),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(envWith({ GATEWAY_DEVICE_CALL_TIMEOUT_MS: invalid })),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(
          envWith({ GATEWAY_SOCKET_STALE_THRESHOLD_MS: invalid }),
        ),
      ).toThrow(GatewayConfigError);
      expect(() =>
        readGatewayConfig(envWith({ GATEWAY_ONLINE_PROBE_TIMEOUT_MS: invalid })),
      ).toThrow(GatewayConfigError);
    }
    expect(() =>
      parsePositiveIntEnv("X", "999999999999999999999999", 1),
    ).toThrow(GatewayConfigError);
    expect(() =>
      parsePositiveIntEnv("X", "0", 1),
    ).toThrow(GatewayConfigError);
    expect(() => parsePositiveIntEnv("X", 42, 1)).toThrow(GatewayConfigError);
    expect(() => parseBooleanEnv("X", true, false)).toThrow(GatewayConfigError);
    expect(parsePositiveIntEnv("X", "42", 1)).toBe(42);
    expect(parsePositiveIntEnv("X", undefined, 1)).toBe(1);
  });

  it("wires env-derived codemode options into buildTools and lets explicit options override defaults", async () => {
    const devices = makeDevices();
    const defaults = buildTools(devices)[0]!;
    expect(defaults.description).toContain(
      "The catalog is complete. Do not guess tool names.",
    );

    const envOptions = readGatewayConfig(
      envWith({
        CODEMODE_TOKEN_BUDGET: "1",
        CODEMODE_MAX_TOOL_CALLS: "1",
      }),
    ).codemode;
    const fromEnv = buildTools(devices, { codemode: envOptions })[0]!;
    expect(fromEnv.description).toContain("The catalog is partial.");
    const limited = await fromEnv.handler(
      {
        code: "await tools.workstation.ping({}); await tools.workstation.ping({});",
      },
      new AbortController().signal,
    );
    expect(limited.isError).toBe(true);

    const explicitOverride = buildTools(devices, {
      codemode: {
        ...envOptions,
        tokenBudget: 2_000,
        maxToolCalls: 25,
      },
    })[0]!;
    expect(explicitOverride.description).toContain(
      "The catalog is complete. Do not guess tool names.",
    );
    const allowed = await explicitOverride.handler(
      {
        code: "await tools.workstation.ping({}); return await tools.workstation.ping({});",
      },
      new AbortController().signal,
    );
    expect(allowed.isError).toBeUndefined();
  });
});
