import os from 'os';
import { pool } from '../db/pool';
import { logger } from '../common/logger';

export type JobProcessor = (jobId: string) => Promise<void>;

/**
 * Bounded, database-backed worker pool for import jobs.
 *
 * - At most `concurrency` jobs run at once in this process (a counter of in-flight jobs; no thread or
 *   promise is created beyond that). Node runs our JS on one thread; import work is I/O bound
 *   (file streaming + Postgres round-trips), so async concurrency is the right "pool" here.
 * - Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so several app instances can share the
 *   import_jobs table as a queue without ever processing the same job twice.
 * - A heartbeat is written while a job runs; jobs whose worker died (no heartbeat for staleAfterSec)
 *   are put back in the queue. Processing is idempotent, so a re-run is safe.
 * - Uploads call kick() to start immediately; a timer polls as a fallback.
 */
export class ImportWorkerPool {
  private running = 0;
  /** Jobs this pool is running right now; never re-queued by this pool, however old their heartbeat looks. */
  private readonly active = new Set<string>();
  private stopped = true;
  private filling = false;
  private timer: NodeJS.Timeout | null = null;
  readonly workerId = `${os.hostname()}:${process.pid}`;

  constructor(
    private readonly concurrency: number,
    private readonly processor: JobProcessor,
    private readonly pollMs = 2000,
    private readonly staleAfterSec = 120,
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => this.kick(), this.pollMs);
    this.kick();
    logger.info({ concurrency: this.concurrency, workerId: this.workerId }, 'import worker pool started');
  }

  /** Stop claiming new jobs and wait (bounded) for running ones to finish. */
  async stop(timeoutMs = 30_000) {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    const deadline = Date.now() + timeoutMs;
    while (this.running > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }

  get activeJobs() {
    return this.running;
  }

  kick() {
    if (this.stopped || this.filling) return;
    this.filling = true;
    this.fill()
      .catch((err) => logger.error({ err }, 'import worker poll failed'))
      .finally(() => { this.filling = false; });
  }

  private async fill() {
    await this.requeueStale();
    while (!this.stopped && this.running < this.concurrency) {
      const jobId = await this.claim();
      if (!jobId) break;
      this.running++;
      this.active.add(jobId);
      this.run(jobId).finally(() => {
        this.active.delete(jobId);
        this.running--;
        this.kick();
      });
    }
  }

  private async claim(): Promise<string | null> {
    const { rows } = await pool.query(
      `UPDATE import_jobs SET status = 'PROCESSING', worker_id = $1, started_at = COALESCE(started_at, now()), heartbeat_at = now()
        WHERE id = (SELECT id FROM import_jobs WHERE status = 'QUEUED' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING id`,
      [this.workerId],
    );
    return rows[0]?.id ?? null;
  }

  private async run(jobId: string) {
    const heartbeat = setInterval(() => {
      pool.query('UPDATE import_jobs SET heartbeat_at = now() WHERE id = $1', [jobId]).catch(() => undefined);
    }, Math.min(15_000, (this.staleAfterSec * 1000) / 4));
    try {
      await this.processor(jobId);
    } catch (err) {
      logger.error({ err, jobId }, 'import job crashed');
      await pool
        .query(`UPDATE import_jobs SET status = 'FAILED', error_message = 'Unexpected error', finished_at = now() WHERE id = $1`, [jobId])
        .catch(() => undefined);
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async requeueStale() {
    // Our own running jobs are excluded: otherwise a stale-looking heartbeat would let this pool claim
    // the same job a second time and run it twice in parallel.
    const { rowCount } = await pool.query(
      `UPDATE import_jobs SET status = 'QUEUED', worker_id = NULL
        WHERE status = 'PROCESSING' AND heartbeat_at < now() - make_interval(secs => $1)
          AND NOT (id = ANY($2::uuid[]))`,
      [this.staleAfterSec, [...this.active]],
    );
    if (rowCount) logger.warn({ count: rowCount }, 're-queued stale import jobs');
  }
}

let instance: ImportWorkerPool | null = null;

export function setImportWorker(worker: ImportWorkerPool | null) {
  instance = worker;
}

export function getImportWorker(): ImportWorkerPool | null {
  return instance;
}
