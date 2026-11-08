# Database

Gateway data lives in Cloudflare D1 (`device-mcp-gateway`) and is accessed with Drizzle ORM.

- Schema: `packages/gateway/src/db/`
- Migrations: `packages/gateway/drizzle/`
- Wrangler applies the generated SQL directly because the D1 binding sets `migrations_dir` to `drizzle`.
- D1 records applied files in the `d1_migrations` table. Wrangler does not read Drizzle's `drizzle/meta/` folder.

Run the commands below from `packages/gateway`, or prefix them with `pnpm --filter @device-mcp/gateway`.

## Workflow

1. Edit the Drizzle schema.
2. Generate SQL and snapshot metadata:

   ```sh
   pnpm db:generate
   ```

3. Review the new `.sql` file in `drizzle/`. Never edit generated SQL by hand.
4. Apply and inspect the local database:

   ```sh
   pnpm db:apply-local
   pnpm db:list
   ```

5. Apply to the remote database:

   ```sh
   pnpm db:apply-remote
   pnpm db:list:remote
   ```

6. Commit the schema change together with the generated `.sql`, `drizzle/meta/_journal.json`, and snapshot.

Local D1 state is stored in `packages/gateway/.wrangler/` and is ignored by git.

## Existing database baseline

Wrangler only knows about migrations recorded in `d1_migrations`. If a database already has the schema from `0000_blue_pestilence.sql` but no migration history, applying would try to recreate existing tables. Record the baseline once instead of re-running the SQL:

```sh
pnpm exec wrangler d1 execute device-mcp-gateway --remote --command "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL); INSERT INTO d1_migrations (name) VALUES ('0000_blue_pestilence.sql');"
```

Then run `pnpm db:list:remote` and confirm it reports no migrations to apply. Only use this when the existing schema already matches that migration.

The current remote database was reset and rebuilt through `pnpm db:apply-remote`, so its baseline is already recorded and no manual baseline step is needed.
