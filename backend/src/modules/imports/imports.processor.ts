import type { PoolClient } from 'pg';
import { pool, withTransaction } from '../../db/pool';
import { isPgError, PG } from '../../common/dbErrors';
import { logger } from '../../common/logger';
import { ImportFileError, validateRow, type ImportRow, type RawRow } from './importFormat';
import { countRows, readRows, type SourceRow } from './parsers/rowReader';

/*
 * BULK IMPORT PIPELINE (one job)
 * ------------------------------
 *  Pass 1  Stream the file in batches of IMPORT_BATCH_SIZE rows. Per batch:
 *            a) format-validate every row (all errors collected per row);
 *            b) in-file duplicates: employee_id / email already seen earlier in the file -> FAILED
 *               (only the keys are kept in memory, not the rows);
 *            c) department / position codes checked against a small in-memory reference cache;
 *            d) ONE query finds existing employees for the batch's ids/emails:
 *                 same id + same email  -> SKIPPED  (re-upload of an already-imported row: idempotent retry)
 *                 same id, other email  -> FAILED   (conflicting duplicate)
 *                 email used by other id-> FAILED
 *            e) manager_employee_id: must be an ACTIVE existing employee. If it isn't in the DB yet it may be
 *               a later row of this file -> the row is parked in import_deferred_rows;
 *            f) inserts run in ONE transaction per batch with a SAVEPOINT per row, so a row failing at the
 *               database (e.g. position just taken) never affects the other rows of the batch;
 *            g) row results + job counters are written in that same transaction => progress is exact and a
 *               crash mid-batch rolls back the whole batch (the job is retried from the start).
 *  Pass 2+ Deferred rows are retried in rounds (their manager may have been inserted meanwhile).
 *          A round that resolves nothing ends the loop; what remains fails with "manager not found
 *          (missing, its row failed, or a circular reference inside the file)".
 *
 *  Why no cycle check is needed: every imported employee is inserted as a LEAF (nobody reports to a row
 *  that doesn't exist yet), and a row is only inserted once its manager exists. A new leaf can never close
 *  a loop; a loop inside the file can never be resolved and is reported as failed.
 *
 *  Idempotency: rows already in the DB with the same employee_id+email are SKIPPED (or counted as
 *  success if this very job created them on an earlier, interrupted run), so re-running a job or
 *  re-uploading a corrected failed-row file never creates duplicates.
 */

type Outcome =
  | { kind: 'SUCCESS' }
  | { kind: 'FAILED'; errors: string[] }
  | { kind: 'SKIPPED'; errors: string[] }
  | { kind: 'DEFERRED' };

interface RowState {
  source: SourceRow;
  value: ImportRow | null;
  outcome?: Outcome;
  managerId?: number | null;
}

export interface ProcessOptions {
  batchSize: number;
}

class ImportRun {
  private departments = new Map<string, { id: number; active: boolean }>();
  private positions = new Map<string, { id: number; active: boolean; code: string }>();
  private seenIds = new Map<string, number>();
  private seenEmails = new Map<string, number>();

  constructor(private readonly jobId: string, private readonly actorId: number) {}

  async loadReferenceData() {
    const [d, p] = await Promise.all([
      pool.query('SELECT id, upper(code) AS code, is_active FROM departments'),
      pool.query('SELECT id, upper(code) AS code, code AS display, is_active FROM positions'),
    ]);
    d.rows.forEach((r) => this.departments.set(r.code, { id: r.id, active: r.is_active }));
    p.rows.forEach((r) => this.positions.set(r.code, { id: r.id, active: r.is_active, code: r.display }));
  }

  /** Processes one batch. phase=FIRST_PASS for streamed rows, DEFERRED for retried rows. */
  async processBatch(rows: SourceRow[], phase: 'FIRST_PASS' | 'DEFERRED') {
    const states: RowState[] = rows.map((source) => ({ source, value: null }));

    // a-c) format, in-file duplicates, reference codes
    for (const s of states) {
      const { value, errors } = validateRow(s.source.data);
      if (phase === 'FIRST_PASS') this.checkInFileDuplicates(s.source, errors);
      if (value) {
        const dept = this.departments.get(value.departmentCode.toUpperCase());
        if (!dept) errors.push(`department_code '${value.departmentCode}' does not exist`);
        else if (!dept.active) errors.push(`department_code '${value.departmentCode}' is inactive`);
        if (value.positionCode) {
          const pos = this.positions.get(value.positionCode.toUpperCase());
          if (!pos) errors.push(`position_code '${value.positionCode}' does not exist`);
          else if (!pos.active) errors.push(`position_code '${value.positionCode}' is inactive`);
        }
      }
      if (errors.length) s.outcome = { kind: 'FAILED', errors };
      else s.value = value;
    }

    // d) existing employees
    const pending = states.filter((s) => !s.outcome);
    if (pending.length) {
      const { rows: existing } = await pool.query(
        `SELECT upper(employee_code) AS code, lower(email) AS email, import_job_id
           FROM employees WHERE upper(employee_code) = ANY($1) OR lower(email) = ANY($2)`,
        [pending.map((s) => s.value!.employeeId.toUpperCase()), pending.map((s) => s.value!.email)],
      );
      const byCode = new Map(existing.map((e) => [e.code, e]));
      const byEmail = new Map(existing.map((e) => [e.email, e]));
      for (const s of pending) {
        const v = s.value!;
        const sameCode = byCode.get(v.employeeId.toUpperCase());
        const sameEmail = byEmail.get(v.email);
        if (sameCode && sameCode.email === v.email) {
          s.outcome = sameCode.import_job_id === this.jobId
            ? { kind: 'SUCCESS' } // created by an earlier (interrupted) run of this same job
            : { kind: 'SKIPPED', errors: ['Employee already exists with the same employee_id and email - skipped, no changes made'] };
        } else if (sameCode) {
          s.outcome = { kind: 'FAILED', errors: [`employee_id '${v.employeeId}' already exists with a different email`] };
        } else if (sameEmail) {
          s.outcome = { kind: 'FAILED', errors: [`email '${v.email}' is already used by employee ${sameEmail.code}`] };
        }
      }
    }

    // e) manager references
    const needManager = states.filter((s) => !s.outcome && s.value!.managerEmployeeId);
    if (needManager.length) {
      const { rows: managers } = await pool.query(
        'SELECT id, upper(employee_code) AS code, employment_status FROM employees WHERE upper(employee_code) = ANY($1)',
        [needManager.map((s) => s.value!.managerEmployeeId!.toUpperCase())],
      );
      const byCode = new Map(managers.map((m) => [m.code, m]));
      for (const s of needManager) {
        const m = byCode.get(s.value!.managerEmployeeId!.toUpperCase());
        if (!m) s.outcome = { kind: 'DEFERRED' };
        else if (m.employment_status !== 'ACTIVE') {
          s.outcome = { kind: 'FAILED', errors: [`manager '${s.value!.managerEmployeeId}' is not an active employee`] };
        } else s.managerId = m.id;
      }
    }

    // f + g) insert & record, one transaction per batch
    await withTransaction(async (client) => {
      for (const s of states) {
        if (!s.outcome) s.outcome = await this.insertRow(client, s);
      }
      await this.record(client, states, phase);
    });
  }

  private checkInFileDuplicates(source: SourceRow, errors: string[]) {
    const id = String(source.data.employee_id ?? '').trim().toUpperCase();
    const email = String(source.data.email ?? '').trim().toLowerCase();
    if (id) {
      const first = this.seenIds.get(id);
      if (first !== undefined) errors.push(`duplicate employee_id in file (first seen at row ${first})`);
      else this.seenIds.set(id, source.rowNumber);
    }
    if (email) {
      const first = this.seenEmails.get(email);
      if (first !== undefined) errors.push(`duplicate email in file (first seen at row ${first})`);
      else this.seenEmails.set(email, source.rowNumber);
    }
  }

  private async insertRow(client: PoolClient, s: RowState): Promise<Outcome> {
    const v = s.value!;
    const dept = this.departments.get(v.departmentCode.toUpperCase())!;
    const position = v.positionCode ? this.positions.get(v.positionCode.toUpperCase())! : null;

    await client.query('SAVEPOINT import_row');
    try {
      const { rows: [created] } = await client.query(
        `INSERT INTO employees (employee_code, first_name, last_name, email, date_of_joining, department_id, manager_id,
                                employment_status, deactivated_at, import_job_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::varchar, CASE WHEN $8::varchar = 'INACTIVE' THEN now() END, $9)
         ON CONFLICT DO NOTHING RETURNING id`,
        [v.employeeId, v.firstName, v.lastName, v.email, v.dateOfJoining, dept.id, s.managerId ?? null, v.employmentStatus, this.jobId],
      );
      if (!created) {
        await client.query('ROLLBACK TO SAVEPOINT import_row');
        return { kind: 'FAILED', errors: ['employee_id or email was created by someone else while the import was running'] };
      }
      if (position) {
        await client.query(
          `INSERT INTO employee_position_assignments (employee_id, position_id, start_date, assigned_by) VALUES ($1, $2, $3, $4)`,
          [created.id, position.id, v.dateOfJoining, this.actorId],
        );
      }
      await client.query(
        `INSERT INTO employee_audit_log (employee_id, actor_id, action, changes) VALUES ($1, $2, 'IMPORTED', $3)`,
        [created.id, this.actorId, JSON.stringify({ jobId: this.jobId, row: s.source.rowNumber })],
      );
      await client.query('RELEASE SAVEPOINT import_row');
      return { kind: 'SUCCESS' };
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT import_row');
      if (isPgError(err, PG.UNIQUE_VIOLATION, 'epa_one_active_per_position')) {
        return { kind: 'FAILED', errors: [`position_code '${position!.code}' is already occupied (by an existing employee or an earlier row)`] };
      }
      logger.warn({ err, jobId: this.jobId, row: s.source.rowNumber }, 'import row failed at database');
      return { kind: 'FAILED', errors: [`could not be saved: ${(err as Error).message}`] };
    }
  }

  private async record(client: PoolClient, states: RowState[], phase: 'FIRST_PASS' | 'DEFERRED') {
    let success = 0, failed = 0, skipped = 0, finalized = 0;
    for (const s of states) {
      const o = s.outcome!;
      if (o.kind === 'DEFERRED') {
        if (phase === 'FIRST_PASS') {
          await client.query(
            'INSERT INTO import_deferred_rows (job_id, row_number, raw_data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [this.jobId, s.source.rowNumber, JSON.stringify(s.source.data)],
          );
        }
        continue;
      }
      finalized++;
      if (phase === 'DEFERRED') {
        await client.query('DELETE FROM import_deferred_rows WHERE job_id = $1 AND row_number = $2', [this.jobId, s.source.rowNumber]);
      }
      if (o.kind === 'SUCCESS') success++;
      else {
        if (o.kind === 'FAILED') failed++;
        else skipped++;
        await client.query(
          `INSERT INTO import_row_results (job_id, row_number, outcome, raw_data, errors) VALUES ($1, $2, $3, $4, $5)`,
          [this.jobId, s.source.rowNumber, o.kind, JSON.stringify(s.source.data), o.errors.join('; ')],
        );
      }
    }
    // clock_timestamp(), not now(): now() is the time the batch transaction STARTED. On a slow database a
    // batch can run for minutes, and writing its start time would move the heartbeat into the past, making
    // the job look stale and get re-queued while it is still running.
    await client.query(
      `UPDATE import_jobs SET processed_rows = processed_rows + $2, success_rows = success_rows + $3,
              failed_rows = failed_rows + $4, skipped_rows = skipped_rows + $5, heartbeat_at = clock_timestamp()
        WHERE id = $1`,
      [this.jobId, finalized, success, failed, skipped],
    );
  }

  /** Retries parked rows in rounds until a round makes no progress; the rest fail. */
  async resolveDeferred(batchSize: number) {
    const remaining = async () =>
      (await pool.query('SELECT count(*)::int AS n FROM import_deferred_rows WHERE job_id = $1', [this.jobId])).rows[0].n as number;

    let before = await remaining();
    while (before > 0) {
      let after = -1;
      let lastRow = 0;
      for (;;) {
        const { rows } = await pool.query(
          `SELECT row_number, raw_data FROM import_deferred_rows WHERE job_id = $1 AND row_number > $2
           ORDER BY row_number LIMIT $3`,
          [this.jobId, lastRow, batchSize],
        );
        if (!rows.length) break;
        lastRow = rows[rows.length - 1].row_number;
        await this.processBatch(rows.map((r) => ({ rowNumber: r.row_number, data: r.raw_data as RawRow })), 'DEFERRED');
      }
      after = await remaining();
      if (after === before) {
        await this.failUnresolved();
        break;
      }
      before = after;
    }
  }

  private async failUnresolved() {
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        'DELETE FROM import_deferred_rows WHERE job_id = $1 RETURNING row_number, raw_data',
        [this.jobId],
      );
      for (const r of rows) {
        await client.query(
          `INSERT INTO import_row_results (job_id, row_number, outcome, raw_data, errors) VALUES ($1, $2, 'FAILED', $3, $4)`,
          [this.jobId, r.row_number, JSON.stringify(r.raw_data),
            `manager_employee_id '${r.raw_data.manager_employee_id}' not found: not an existing employee and not a valid row in this file (or part of a circular reference)`],
        );
      }
      await client.query(
        'UPDATE import_jobs SET processed_rows = processed_rows + $2, failed_rows = failed_rows + $2 WHERE id = $1',
        [this.jobId, rows.length],
      );
    });
  }
}

/** Runs one job end to end. Safe to re-run for the same job (see idempotency note above). */
export async function processImportJob(jobId: string, opts: ProcessOptions): Promise<void> {
  const { rows: [job] } = await pool.query('SELECT * FROM import_jobs WHERE id = $1', [jobId]);
  if (!job) throw new Error(`Import job ${jobId} not found`);

  // Reset progress from any earlier interrupted attempt.
  await pool.query('DELETE FROM import_row_results WHERE job_id = $1', [jobId]);
  await pool.query('DELETE FROM import_deferred_rows WHERE job_id = $1', [jobId]);
  await pool.query(
    `UPDATE import_jobs SET status = 'PROCESSING', processed_rows = 0, success_rows = 0, failed_rows = 0, skipped_rows = 0,
            error_message = NULL, started_at = COALESCE(started_at, now()), heartbeat_at = now() WHERE id = $1`,
    [jobId],
  );

  try {
    const total = await countRows(job.stored_path, job.file_type);
    if (total === 0) throw new ImportFileError('The file contains a header but no data rows');
    await pool.query('UPDATE import_jobs SET total_rows = $2 WHERE id = $1', [jobId, total]);

    const run = new ImportRun(jobId, job.created_by);
    await run.loadReferenceData();

    let batch: SourceRow[] = [];
    for await (const row of readRows(job.stored_path, job.file_type)) {
      batch.push(row);
      if (batch.length >= opts.batchSize) {
        await run.processBatch(batch, 'FIRST_PASS');
        batch = [];
      }
    }
    if (batch.length) await run.processBatch(batch, 'FIRST_PASS');
    await run.resolveDeferred(opts.batchSize);

    await pool.query(
      `UPDATE import_jobs SET status = CASE WHEN failed_rows > 0 THEN 'COMPLETED_WITH_ERRORS' ELSE 'COMPLETED' END,
              finished_at = now() WHERE id = $1`,
      [jobId],
    );
  } catch (err) {
    const message = err instanceof ImportFileError ? err.message : 'Unexpected error while processing the file';
    if (!(err instanceof ImportFileError)) logger.error({ err, jobId }, 'import job failed');
    await pool.query(
      `UPDATE import_jobs SET status = 'FAILED', error_message = $2, finished_at = now() WHERE id = $1`,
      [jobId, message],
    );
  }
}
