import { env } from './config/env';
import { createApp } from './app';
import { logger } from './common/logger';
import { pool } from './db/pool';
import { ImportWorkerPool, setImportWorker } from './jobs/importWorker';
import { processImportJob } from './modules/imports/imports.processor';

const app = createApp();
const server = app.listen(env.PORT, () => logger.info(`API listening on http://localhost:${env.PORT} (docs: /api/docs)`));

const worker = new ImportWorkerPool(env.IMPORT_WORKER_CONCURRENCY, (jobId) =>
  processImportJob(jobId, { batchSize: env.IMPORT_BATCH_SIZE }),
);
setImportWorker(worker);
worker.start();

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close();
  await worker.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
