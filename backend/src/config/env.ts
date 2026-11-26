import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Single .env at the repo root (src/config or dist/config -> ../../../.env).
// In Docker the variables come from docker-compose instead and this file is simply absent.
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Tests run against a separate database so they can freely truncate tables.
if (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DB_POOL_MAX: z.coerce.number().int().min(1).default(10),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  CORS_ORIGIN: z.string().default('*'),
  UPLOAD_DIR: z.string().default(path.resolve(__dirname, '../../uploads')),
  IMPORT_MAX_FILE_MB: z.coerce.number().default(10),
  IMPORT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  IMPORT_BATCH_SIZE: z.coerce.number().int().min(1).default(500),
});

export const env = EnvSchema.parse(process.env);
