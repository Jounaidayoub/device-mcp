import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { getAuthTables } from "better-auth/db";
import { jwt } from "better-auth/plugins";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createLocalJWKSet,
  jwtVerify,
  SignJWT,
  importJWK,
  type JWTPayload,
} from "jose";

export const AUTH_RESOURCE = "https://device-mcp.local/mcp";
export const DEFAULT_BASE_URL = "http://127.0.0.1:3000/api/auth";
export const DEFAULT_DB_PATH = join(process.cwd(), ".data/auth.sqlite");

export class AuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface CreateAuthOptions {
  database?: Database.Database;
  databasePath?: string;
  secret?: string;
  baseURL?: string;
  disableJwksEncryption?: boolean;
}

export interface AuthInstance {
  auth: {
    handler: (request: Request) => Promise<Response>;
    api: unknown;
  };
  database: Database.Database;
  baseURL: string;
}

const FIELD_TYPES: Record<string, string> = {
  string: "TEXT",
  number: "REAL",
  boolean: "INTEGER",
  date: "TIMESTAMP",
};

export function ensureSchema(
  database: Database.Database,
  authOptions: Record<string, unknown>,
): void {
  const tables = getAuthTables(authOptions as never) as Record<
    string,
    { fields: Record<string, { type: string }> }
  >;
  for (const [name, def] of Object.entries(tables)) {
    const columns = ["id TEXT PRIMARY KEY"];
    for (const [field, spec] of Object.entries(def.fields)) {
      columns.push(`"${field}" ${FIELD_TYPES[spec.type] ?? "TEXT"}`);
    }
    database.exec(`CREATE TABLE IF NOT EXISTS "${name}" (${columns.join(", ")})`);
  }
}

export function createAuth(options: CreateAuthOptions = {}): AuthInstance {
  const baseURL = options.baseURL ?? process.env.BETTER_AUTH_URL ?? DEFAULT_BASE_URL;
  const secret =
    options.secret ??
    process.env.BETTER_AUTH_SECRET ??
    randomBytes(32).toString("hex");
  let database = options.database;
  if (!database) {
    const path = options.databasePath ?? process.env.AUTH_DB_PATH ?? DEFAULT_DB_PATH;
    mkdirSync(join(path, ".."), { recursive: true });
    database = new Database(path);
  }
  const trustedOrigins = process.env.TRUSTED_ORIGIN
    ? process.env.TRUSTED_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean)
    : undefined;
  const authOptions = {
    secret,
    baseURL,
    database,
    emailAndPassword: { enabled: true },
    disabledPaths: ["/token"] as string[],
    ...(trustedOrigins ? { trustedOrigins } : {}),
    plugins: [
      jwt({
        disableSettingJwtHeader: true,
        ...(options.disableJwksEncryption
          ? { jwks: { disablePrivateKeyEncryption: true } }
          : {}),
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: AUTH_RESOURCE,
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  };
  ensureSchema(database, authOptions);
  return { auth: betterAuth(authOptions as never), database, baseURL };
}

export async function signUpUser(
  instance: AuthInstance,
  email: string,
  password: string,
  name = "Synthetic User",
): Promise<{ id: string }> {
  const result = await (
    instance.auth.api as unknown as {
      signUpEmail: (input: {
        body: { name: string; email: string; password: string };
      }) => Promise<{ user?: { id?: string } }>;
    }
  ).signUpEmail({ body: { name, email, password } });
  if (!result.user?.id) throw new Error("signUpEmail returned no user");
  return { id: result.user.id };
}

export interface McpVerifier {
  verify(token: string): Promise<{ sub: string; azp: string }>;
}

export async function createVerifier(instance: AuthInstance): Promise<McpVerifier> {
  const res = await instance.auth.handler(
    new Request(`${instance.baseURL}/jwks`),
  );
  if (!res.ok) throw new AuthError(401, "jwks endpoint unavailable");
  const jwks = (await res.json()) as { keys: unknown[] };
  const local = createLocalJWKSet(jwks as never);
  return {
    async verify(token: string) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, local, {
          issuer: instance.baseURL,
          audience: AUTH_RESOURCE,
        }));
      } catch (cause) {
        const code = (cause as { code?: string }).code ?? "";
        const message = (cause as Error).message ?? "";
        if (code.includes("AUDIENCE") || (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && message.includes("aud"))) {
          throw new AuthError(403, "token audience does not match MCP resource");
        }
        throw new AuthError(401, "invalid access token");
      }
      const azp = payload.azp;
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        throw new AuthError(401, "access token missing sub");
      }
      if (typeof azp !== "string" || azp.length === 0) {
        throw new AuthError(401, "access token missing azp");
      }
      return { sub: payload.sub, azp };
    },
  };
}

export async function mintAccessToken(
  instance: AuthInstance,
  claims: {
    sub: string;
    azp?: string;
    audience?: string;
    expiresInSeconds?: number;
  },
): Promise<string> {
  const verifierRes = await instance.auth.handler(
    new Request(`${instance.baseURL}/jwks`),
  );
  const jwks = (await verifierRes.json()) as {
    keys: ({ kid?: string })[];
  };
  const row = instance.database
    .prepare("SELECT id, privateKey, alg FROM jwks ORDER BY createdAt DESC LIMIT 1")
    .get() as
    | { id: string; privateKey: string; alg: string | null }
    | undefined;
  if (!row) throw new Error("no jwks signing key loaded");
  const parsed = JSON.parse(row.privateKey) as unknown;
  const privateWebKey = (typeof parsed === "string" ? JSON.parse(parsed) : parsed) as never;
  const privateKey = await importJWK(privateWebKey, row.alg ?? "EdDSA");
  return new SignJWT({ azp: claims.azp ?? "test-client", sub: claims.sub })
    .setProtectedHeader({ alg: row.alg ?? "EdDSA", kid: jwks.keys[0]?.kid ?? row.id })
    .setIssuer(instance.baseURL)
    .setAudience(claims.audience ?? AUTH_RESOURCE)
    .setExpirationTime(`${claims.expiresInSeconds ?? 300}s`)
    .sign(privateKey);
}
