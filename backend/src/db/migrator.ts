import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

/**
 * Minimal forward-only SQL migration runner.
 *
 * - Files in ./migrations named <timestamp>_<name>.sql are applied in lexical order.
 * - Only the "-- Up Migration" section is executed; "-- Down Migration" is kept for manual rollback.
 * - Each file runs in its own transaction and is recorded in schema_migrations.
 * - A session advisory lock ensures two app instances starting together don't both migrate.
 *   (Neon: use the DIRECT connection string - advisory session locks don't survive a transaction pooler.)
 */
const MIGRATION_LOCK_KEY = 727_001;
export const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

function upSection(sql: string): string {
  const up = sql.search(/^\s*--\s*up migration/im);
  const down = sql.search(/^\s*--\s*down migration/im);
  const start = up >= 0 ? up : 0;
  return down > start ? sql.slice(start, down) : sql.slice(start);
}

export async function migrate(databaseUrl: string, log: (msg: string) => void = console.log): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = upSection(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
      applied.push(file);
      log(`applied ${file}`);
    }
    if (!applied.length) log('database is up to date');
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}
