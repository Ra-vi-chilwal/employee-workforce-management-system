import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { stringify } from 'csv-stringify/sync';
import { pool } from '../../db/pool';
import { env } from '../../config/env';
import { NotFoundError, ValidationError } from '../../common/errors';
import { toPage } from '../../common/validation';
import { getImportWorker } from '../../jobs/importWorker';
import { IMPORT_COLUMNS } from './importFormat';

const toJob = (r: any) => ({
  id: r.id,
  fileName: r.original_name,
  fileType: r.file_type,
  status: r.status,
  totalRows: r.total_rows,
  processedRows: r.processed_rows,
  successRows: r.success_rows,
  failedRows: r.failed_rows,
  skippedRows: r.skipped_rows,
  progressPercent: r.total_rows > 0 ? Math.min(100, Math.round((r.processed_rows / r.total_rows) * 100)) : (r.status.startsWith('COMPLETED') ? 100 : 0),
  errorMessage: r.error_message,
  uploadedBy: r.uploaded_by,
  createdAt: r.created_at.toISOString(),
  startedAt: r.started_at ? r.started_at.toISOString() : null,
  finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
});

const JOB_SELECT = `
  SELECT j.*, e.first_name || ' ' || e.last_name AS uploaded_by
    FROM import_jobs j JOIN employees e ON e.id = j.created_by`;

/** Stores the upload (already on disk via multer) as a QUEUED job and nudges the worker pool. */
export async function createImportJob(file: Express.Multer.File | undefined, actorId: number) {
  if (!file) throw new ValidationError('A file is required (form field "file")');
  if (file.size === 0) {
    fs.rm(file.path, () => undefined);
    throw new ValidationError('The uploaded file is empty');
  }
  const ext = path.extname(file.originalname).toLowerCase().slice(1) as 'csv' | 'xlsx';
  const id = path.basename(file.filename, path.extname(file.filename));
  await pool.query(
    `INSERT INTO import_jobs (id, original_name, stored_path, file_type, created_by) VALUES ($1, $2, $3, $4, $5)`,
    [id, file.originalname.slice(0, 255), file.path, ext, actorId],
  );
  getImportWorker()?.kick();
  return getImportJob(id);
}

export function newStoredFileName(originalName: string) {
  return `${randomUUID()}${path.extname(originalName).toLowerCase()}`;
}

export async function getImportJob(id: string) {
  const { rows } = await pool.query(`${JOB_SELECT} WHERE j.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('Import job');
  return toJob(rows[0]);
}

export async function listImportJobs(page: number, pageSize: number) {
  const { rows } = await pool.query(
    `SELECT x.*, count(*) OVER() AS total FROM (${JOB_SELECT}) x ORDER BY x.created_at DESC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize],
  );
  return toPage(rows.map(toJob), rows[0]?.total ?? 0, page, pageSize);
}

export async function listRowResults(id: string, page: number, pageSize: number, outcome?: 'FAILED' | 'SKIPPED') {
  await getImportJob(id);
  const params: unknown[] = [id, pageSize, (page - 1) * pageSize];
  if (outcome) params.push(outcome);
  const { rows } = await pool.query(
    `SELECT row_number, outcome, raw_data, errors, count(*) OVER() AS total
       FROM import_row_results WHERE job_id = $1 ${outcome ? 'AND outcome = $4' : ''}
      ORDER BY row_number LIMIT $2 OFFSET $3`,
    params,
  );
  return toPage(
    rows.map((r) => ({ rowNumber: r.row_number, outcome: r.outcome, data: r.raw_data, errors: r.errors })),
    rows[0]?.total ?? 0, page, pageSize,
  );
}

/**
 * Failed-row report: the original columns (so the file can be corrected and re-uploaded as-is - the
 * extra columns are ignored on import) plus row_number, outcome and error_reason.
 */
export async function failedRowsCsv(id: string, includeSkipped: boolean) {
  const job = await getImportJob(id);
  const { rows } = await pool.query(
    `SELECT row_number, outcome, raw_data, errors FROM import_row_results
      WHERE job_id = $1 ${includeSkipped ? '' : "AND outcome = 'FAILED'"} ORDER BY row_number`,
    [id],
  );
  const header = [...IMPORT_COLUMNS, 'row_number', 'outcome', 'error_reason'];
  const records = rows.map((r) => [...IMPORT_COLUMNS.map((c) => r.raw_data[c] ?? ''), r.row_number, r.outcome, r.errors]);
  const fileName = `${path.basename(job.fileName, path.extname(job.fileName))}_failed_rows.csv`;
  return { fileName, content: stringify([header, ...records]) };
}

export const MAX_UPLOAD_BYTES = () => env.IMPORT_MAX_FILE_MB * 1024 * 1024;
