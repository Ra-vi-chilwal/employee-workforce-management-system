import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { env } from '../config/env';

// bigint (ids, count(*)) -> JS number: our ids will never exceed 2^53.
types.setTypeParser(types.builtins.INT8, (v) => parseInt(v, 10));
// date -> 'YYYY-MM-DD' string, avoiding timezone shifts from converting to JS Date.
types.setTypeParser(types.builtins.DATE, (v) => v);

// TLS is driven by the connection string itself (Neon URLs carry sslmode=require;
// the local Docker URL has none).
export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
});

export type Db = Pool | PoolClient;

/** Convenience: run a query and return its rows. */
export async function query<T extends QueryResultRow = any>(db: Db, text: string, params: unknown[] = []): Promise<T[]> {
  const res = await db.query<T>(text, params);
  return res.rows;
}

/** Run fn inside a single transaction; rolls back on any thrown error. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
