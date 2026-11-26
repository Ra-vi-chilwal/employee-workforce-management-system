import path from 'path';
import dotenv from 'dotenv';
import { migrate } from '../../src/db/migrator';

/**
 * Runs once before the whole test suite: migrates the TEST database.
 * Refuses to run against the main database, because tests truncate tables.
 */
export default async function globalSetup() {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL is not set. Point it at a separate database (local Docker or a Neon "test" branch) - tests wipe tables.');
  }
  if (testUrl === process.env.DATABASE_URL || testUrl === process.env.DATABASE_URL_DIRECT) {
    throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL - tests wipe tables.');
  }
  await migrate(process.env.TEST_DATABASE_URL_DIRECT || testUrl, () => undefined);
}
