import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { validateDatabaseUrl } from "./config.ts";
import { createPool } from "./db.ts";

async function migrate() {
  const databaseUrl = validateDatabaseUrl(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL);
  const directory = new URL("../migrations/", import.meta.url);
  const names = (await readdir(directory)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (!names.length || new Set(names.map(name => name.slice(0, 3))).size !== names.length) throw new Error("MIGRATION_FILES");
  const pool = createPool(databaseUrl);
  try {
    const client = await pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(730015)");
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      )`);
      const result = await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations ORDER BY name");
      const files = await Promise.all(names.map(async name => {
        const sql = (await readFile(new URL(name, directory), "utf8")).replace(/\r\n/g, "\n");
        return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
      }));
      for (const [index, applied] of result.rows.entries()) {
        const local = files[index];
        if (local?.name !== applied.name || local.checksum !== applied.checksum) throw new Error("MIGRATION_HISTORY");
      }
      for (const { name, sql, checksum } of files.slice(result.rows.length)) {
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
          await client.query("COMMIT");
          console.info(`Применена миграция ${name}`);
        } catch {
          await client.query("ROLLBACK");
          throw new Error(`MIGRATION_FAILED ${name}`);
        }
      }
      console.info("Миграции актуальны");
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
migrate().catch(error => {
  const safe = error instanceof Error && /^(Некорректная настройка: DATABASE_URL|MIGRATION_FILES|MIGRATION_HISTORY|MIGRATION_FAILED \d{3}_[a-z0-9_]+\.sql)$/.test(error.message);
  console.error(safe ? `Миграции остановлены (${error.message})` : "Не удалось выполнить миграции");
  process.exitCode = 1;
});
