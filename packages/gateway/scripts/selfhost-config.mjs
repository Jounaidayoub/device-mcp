import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import stripJsonComments from "strip-json-comments";
import { z } from "zod";

const usage = `Usage: node scripts/selfhost-config.mjs --name <worker-name> --d1-name <database-name> --d1-id <database-id> --public-url <https-origin>`;
const optionSchema = z.object({
  name: z.string().regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
    "--name must be 1-63 alphanumeric or hyphen characters, starting and ending with an alphanumeric character",
  ),
  "d1-name": z.string().regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
    "--d1-name must be 1-64 alphanumeric, underscore, or hyphen characters, starting with an alphanumeric character",
  ),
  "d1-id": z.guid("--d1-id must be a UUID"),
  "public-url": z.string()
    .refine((value) => URL.canParse(value), { error: "--public-url must be a valid HTTPS origin", abort: true })
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && url.origin === value;
    }, "--public-url must be an HTTPS origin with no path, query, fragment, credentials, or trailing slash"),
});
const databaseIdError = "Base wrangler.jsonc must define a D1 database_id";
const databaseSchema = z.looseObject({
  database_id: z.string(databaseIdError).min(1, databaseIdError),
}, "Base wrangler.jsonc has an invalid d1_databases binding");
const baseConfigSchema = z.looseObject({
  d1_databases: z.tuple([databaseSchema], "Base wrangler.jsonc must define exactly one d1_databases binding"),
  vars: z.looseObject({}).optional().catch(undefined),
}, "Base wrangler.jsonc must be a JSON object");

function fail(message) {
  throw new Error(message);
}

function parseOptions() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        name: { type: "string" },
        "d1-name": { type: "string" },
        "d1-id": { type: "string" },
        "public-url": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    fail(`${error.message}\n${usage}`);
  }
  if (parsed.values.help) {
    console.log(usage);
    process.exit(0);
  }
  const missing = Object.keys(optionSchema.shape)
    .filter((key) => !parsed.values[key])
    .map((key) => `--${key}`);
  if (missing.length > 0) fail(`Missing required option(s): ${missing.join(", ")}\n${usage}`);
  const { name, "d1-name": d1Name, "d1-id": d1Id, "public-url": publicUrl } = validate(optionSchema, parsed.values);
  return { name, d1Name, d1Id, publicUrl };
}

function validate(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) fail(result.error.issues[0].message);
  return result.data;
}

try {
  const options = parseOptions();
  const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const source = readFileSync(join(packageDir, "wrangler.jsonc"), "utf8");
  let raw;
  try {
    raw = JSON.parse(stripJsonComments(source, { trailingCommas: true }));
  } catch {
    fail("Base wrangler.jsonc contains invalid JSONC");
  }
  const base = validate(baseConfigSchema, raw);
  const database = base.d1_databases[0];
  if (options.d1Id.toLowerCase() === database.database_id.toLowerCase()) {
    fail("--d1-id must not match the base config database_id");
  }
  const { account_id, route, routes, env, ...baseConfig } = base;
  const { preview_database_id, ...cleanDatabase } = database;
  const config = {
    ...baseConfig,
    name: options.name,
    vars: {
      ...base.vars,
      PUBLIC_GATEWAY_URL: options.publicUrl,
    },
    d1_databases: [{ ...cleanDatabase, database_name: options.d1Name, database_id: options.d1Id }],
  };
  const outPath = join(packageDir, "wrangler.selfhost.jsonc");
  writeFileSync(outPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  console.log(`Wrote ${outPath}`);
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
