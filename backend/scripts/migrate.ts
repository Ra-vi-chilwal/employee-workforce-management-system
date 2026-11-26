/**
 * npm run db:migrate
 * Uses DATABASE_URL_DIRECT when set (Neon direct connection), otherwise DATABASE_URL.
 */
import path from 'path';
import dotenv from 'dotenv';
import { migrate } from '../src/db/migrator';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const databaseUrl = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL (or DATABASE_URL_DIRECT) is not set');
  process.exit(1);
}

migrate(databaseUrl).catch((err) => {
  // Connection failures are often AggregateErrors (IPv4 + IPv6 attempts) with an empty message.
  const details = err?.errors?.length ? err.errors.map((e: Error) => e.message).join(' | ') : '';
  console.error(`Migration failed: ${err?.message || err?.code || 'unknown error'} ${details}`.trim());
  process.exit(1);
});
