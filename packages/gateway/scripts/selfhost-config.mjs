import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const usage = `Usage: node scripts/selfhost-config.mjs --name <worker-name> --d1-name <database-name> --d1-id <database-id> --public-url <https-origin>`;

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
  const { name, "d1-name": d1Name, "d1-id": d1Id, "public-url": publicUrl } = parsed.values;
  const missing = [["--name", name], ["--d1-name", d1Name], ["--d1-id", d1Id], ["--public-url", publicUrl]]
    .filter(([, value]) => !value)
    .map(([flag]) => flag);
  if (missing.length > 0) fail(`Missing required option(s): ${missing.join(", ")}\n${usage}`);
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(name)) {
    fail("--name must be 1-63 alphanumeric or hyphen characters, starting and ending with an alphanumeric character");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(d1Name)) {
    fail("--d1-name must be 1-64 alphanumeric, underscore, or hyphen characters, starting with an alphanumeric character");
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d1Id)) {
    fail("--d1-id must be a UUID");
  }
  let url;
  try {
    url = new URL(publicUrl);
  } catch {
    fail("--public-url must be a valid HTTPS origin");
  }
  if (url.protocol !== "https:" || url.origin !== publicUrl) {
    fail("--public-url must be an HTTPS origin with no path, query, fragment, credentials, or trailing slash");
  }
  return { name, d1Name, d1Id, publicUrl };
}

try {
  const options = parseOptions();
  const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const base = JSON.parse(readFileSync(join(packageDir, "wrangler.jsonc"), "utf8"));
  if (!base || typeof base !== "object" || Array.isArray(base)) fail("Base wrangler.jsonc must be a JSON object");
  if (!Array.isArray(base.d1_databases) || base.d1_databases.length !== 1) {
    fail("Base wrangler.jsonc must define exactly one d1_databases binding");
  }
  const database = base.d1_databases[0];
  if (!database || typeof database !== "object" || Array.isArray(database)) fail("Base wrangler.jsonc has an invalid d1_databases binding");
  if (typeof database.database_id !== "string" || database.database_id.length === 0) {
    fail("Base wrangler.jsonc must define a D1 database_id");
  }
  if (options.d1Id.toLowerCase() === database.database_id.toLowerCase()) {
    fail("--d1-id must not match the base config database_id");
  }
  const { account_id, route, routes, env, ...baseConfig } = base;
  const { preview_database_id, ...cleanDatabase } = database;
  const config = {
    ...baseConfig,
    name: options.name,
    vars: {
      ...(base.vars && typeof base.vars === "object" && !Array.isArray(base.vars) ? base.vars : {}),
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
