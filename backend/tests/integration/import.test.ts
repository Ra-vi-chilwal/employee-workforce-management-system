import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { pool } from '../../src/db/pool';
import { processImportJob } from '../../src/modules/imports/imports.processor';
import { ImportWorkerPool, setImportWorker } from '../../src/jobs/importWorker';
import { generateSample } from '../../scripts/generate-import-sample';
import { app, login } from '../helpers/api';
import { closePool, resetDatabase, tokenFor, users } from '../helpers/testDb';

beforeEach(resetDatabase);
afterAll(closePool);

const HEADER = 'employee_id,first_name,last_name,email,date_of_joining,department_code,position_code,manager_employee_id,employment_status';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ewms-import-'));

async function createJob(content: string | Buffer, ext: 'csv' | 'xlsx' = 'csv'): Promise<string> {
  const id = randomUUID();
  const file = path.join(tmp, `${id}.${ext}`);
  fs.writeFileSync(file, content);
  const { rows: [hr] } = await pool.query(`SELECT id FROM employees WHERE employee_code = 'EMP00001'`);
  await pool.query(
    `INSERT INTO import_jobs (id, original_name, stored_path, file_type, created_by) VALUES ($1, $2, $3, $4, $5)`,
    [id, `test.${ext}`, file, ext, hr.id],
  );
  return id;
}

const job = async (id: string) => (await pool.query('SELECT * FROM import_jobs WHERE id = $1', [id])).rows[0];
const results = async (id: string) =>
  Object.fromEntries((await pool.query('SELECT row_number, outcome, errors FROM import_row_results WHERE job_id = $1', [id])).rows
    .map((r) => [r.row_number, `${r.outcome}: ${r.errors}`]));
const employeeCount = async () => (await pool.query('SELECT count(*)::int AS n FROM employees')).rows[0].n;

describe('row-level validation and isolation', () => {
  const csv = [
    HEADER,
    'N001,Asha,Menon,asha@example.com,2025-01-06,ENG-PLT,PLT-SWE-4,N002,ACTIVE', // 2: manager is a LATER row
    'N002,Karan,Joshi,karan@example.com,2025-01-06,ENG,,EMP00003,ACTIVE', // 3
    'N003,Bad,Email,not-an-email,2025-01-06,ENG,,,ACTIVE', // 4
    'N004,Bad,Date,bad.date@example.com,2025-02-30,ENG,,,ACTIVE', // 5
    'N005,,Missing,missing@example.com,2025-01-06,ENG,,,ACTIVE', // 6
    'N006,Un,Known,unknown@example.com,2025-01-06,NOPE,NOPOS,,ACTIVE', // 7
    'N001,Dup,Id,dup.id@example.com,2025-01-06,ENG,,,ACTIVE', // 8: duplicate id in file
    'N007,Dup,Email,asha@example.com,2025-01-06,ENG,,,ACTIVE', // 9: duplicate email in file
    'EMP00005,Ananya,Iyer,ananya.iyer@ewms.local,2022-07-11,ENG-PLT,,,ACTIVE', // 10: existing -> skipped
    'EMP00006,Rohan,G,other@example.com,2023-01-09,ENG-PLT,,,ACTIVE', // 11: existing id, other email
    'N008,Takes,Occupied,occ@example.com,2025-01-06,ENG-PLT,PLT-SWE-1,,ACTIVE', // 12: occupied position
    'N009,Cy,One,cy1@example.com,2025-01-06,ENG,,N010,ACTIVE', // 13: cycle
    'N010,Cy,Two,cy2@example.com,2025-01-06,ENG,,N009,ACTIVE', // 14: cycle
    'N011,No,Mgr,nomgr@example.com,2025-01-06,ENG,,EMP99999,ACTIVE', // 15: unknown manager
    'N012,Ok,Inactive,inactive@example.com,2025-01-06,ENG,,,inactive', // 16: valid, lower-case status
  ].join('\n');

  it('imports valid rows, rejects invalid ones with row numbers and reasons, and never lets one row break another', async () => {
    const before = await employeeCount();
    const id = await createJob(csv);
    await processImportJob(id, { batchSize: 3 }); // tiny batches: duplicates and references cross batch boundaries

    const j = await job(id);
    expect(j).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', total_rows: 15, processed_rows: 15, success_rows: 3, skipped_rows: 1, failed_rows: 11 });
    expect(await employeeCount()).toBe(before + 3);

    const r = await results(id);
    expect(r[4]).toMatch(/FAILED: email 'not-an-email' is not a valid email/);
    expect(r[5]).toMatch(/date_of_joining '2025-02-30' is not a valid date/);
    expect(r[6]).toMatch(/first_name is required/);
    expect(r[7]).toMatch(/department_code 'NOPE' does not exist; position_code 'NOPOS' does not exist/);
    expect(r[8]).toMatch(/duplicate employee_id in file \(first seen at row 2\)/);
    expect(r[9]).toMatch(/duplicate email in file \(first seen at row 2\)/);
    expect(r[10]).toMatch(/^SKIPPED: Employee already exists/);
    expect(r[11]).toMatch(/already exists with a different email/);
    expect(r[12]).toMatch(/PLT-SWE-1' is already occupied/);
    expect(r[13]).toMatch(/circular reference/);
    expect(r[14]).toMatch(/circular reference/);
    expect(r[15]).toMatch(/EMP99999/);

    // forward reference resolved: N001's manager is N002, which came later in the file
    const { rows } = await pool.query(
      `SELECT e.employee_code, m.employee_code AS mgr, a.position_id IS NOT NULL AS has_pos FROM employees e
         LEFT JOIN employees m ON m.id = e.manager_id
         LEFT JOIN employee_position_assignments a ON a.employee_id = e.id AND a.end_date IS NULL
        WHERE e.employee_code IN ('N001', 'N012')`,
    );
    expect(rows.find((x) => x.employee_code === 'N001')).toMatchObject({ mgr: 'N002', has_pos: true });
  });

  it('re-uploading the same file is safe: nothing is duplicated, imported rows are skipped', async () => {
    await processImportJob(await createJob(csv), { batchSize: 5 });
    const after1 = await employeeCount();

    const second = await createJob(csv);
    await processImportJob(second, { batchSize: 5 });
    expect(await employeeCount()).toBe(after1);
    expect(await job(second)).toMatchObject({ success_rows: 0, skipped_rows: 4 });
  });

  it('re-running an interrupted job counts its own earlier rows as imported, not duplicated', async () => {
    const id = await createJob(csv);
    await processImportJob(id, { batchSize: 4 });
    const first = await job(id);
    await processImportJob(id, { batchSize: 4 }); // e.g. worker crashed and the job was re-queued
    const second = await job(id);
    expect([second.success_rows, second.failed_rows, second.skipped_rows]).toEqual([first.success_rows, first.failed_rows, first.skipped_rows]);
  });

  it('a corrected failed-row file can be uploaded again', async () => {
    const id = await createJob(csv);
    await processImportJob(id, { batchSize: 50 });
    const hr = await login(users.hrAdmin);
    const report = await hr.get(`/api/imports/${id}/failed-rows.csv`);
    expect(report.status).toBe(200);
    expect(report.headers['content-type']).toMatch(/text\/csv/);
    const lines = report.text.trim().split('\n');
    expect(lines[0]).toBe(`${HEADER},row_number,outcome,error_reason`);
    expect(lines).toHaveLength(1 + 11);

    // fix the bad email row and re-upload the report as-is (extra columns are ignored)
    const fixed = lines.map((l) => l.replace('not-an-email', 'fixed@example.com')).join('\n');
    const retry = await createJob(fixed);
    await processImportJob(retry, { batchSize: 50 });
    expect((await job(retry)).success_rows).toBe(1);
  });

  it('fails the whole job with a clear message when required columns are missing', async () => {
    const id = await createJob('employee_id,first_name\nX1,Y\n');
    await processImportJob(id, { batchSize: 10 });
    expect(await job(id)).toMatchObject({ status: 'FAILED', error_message: expect.stringContaining('Missing required column(s): last_name, email') });
  });

  it('reads Excel (.xlsx) files too', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Employees');
    ws.addRow(HEADER.split(','));
    ws.addRow(['X001', 'Excel', 'User', 'excel.user@example.com', new Date(Date.UTC(2025, 0, 6)), 'ENG', '', 'EMP00003', 'ACTIVE']);
    ws.addRow(['X002', 'Bad', 'Row', 'bad', '2025-01-06', 'ENG', '', '', 'ACTIVE']);
    const id = await createJob(Buffer.from(await wb.xlsx.writeBuffer()), 'xlsx');
    await processImportJob(id, { batchSize: 10 });
    expect(await job(id)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', success_rows: 1, failed_rows: 1 });
    const { rows } = await pool.query(`SELECT date_of_joining FROM employees WHERE employee_code = 'X001'`);
    expect(rows[0].date_of_joining).toBe('2025-01-06');
  });
});

describe('the 1,200-row sample file', () => {
  it('processes valid, invalid and duplicate records with exact counts', async () => {
    const { csv, stats } = generateSample(1200);
    const id = await createJob(csv);
    const started = Date.now();
    await processImportJob(id, { batchSize: 500 });

    const j = await job(id);
    expect(j.total_rows).toBe(1200);
    expect(j.processed_rows).toBe(1200);
    expect(j.skipped_rows).toBe(stats.skipped);
    expect(j.success_rows + j.failed_rows + j.skipped_rows).toBe(1200);
    expect(j.failed_rows).toBeGreaterThanOrEqual(stats.invalid); // + rows whose manager row failed
    expect(j.status).toBe('COMPLETED_WITH_ERRORS');
    expect(Date.now() - started).toBeLessThan(60_000);
  });
});

describe('upload API', () => {
  it('only HR can upload; unsupported types are rejected; uploads are queued and processed asynchronously', async () => {
    const managerToken = await tokenFor(app, users.manager);
    const asManager = await request(app).post('/api/imports').set('Authorization', `Bearer ${managerToken}`)
      .attach('file', Buffer.from(`${HEADER}\n`), 'x.csv');
    expect(asManager.status).toBe(403);

    const hrToken = await tokenFor(app, users.hrAdmin);
    const txt = await request(app).post('/api/imports').set('Authorization', `Bearer ${hrToken}`)
      .attach('file', Buffer.from('hello'), 'notes.txt');
    expect(txt.status).toBe(415);
    expect(txt.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');

    const noFile = await request(app).post('/api/imports').set('Authorization', `Bearer ${hrToken}`);
    expect(noFile.status).toBe(422);

    const worker = new ImportWorkerPool(2, (jobId) => processImportJob(jobId, { batchSize: 100 }), 50);
    setImportWorker(worker);
    worker.start();
    try {
      const upload = await request(app).post('/api/imports').set('Authorization', `Bearer ${hrToken}`)
        .attach('file', Buffer.from(`${HEADER}\nU001,Up,Loaded,up@example.com,2025-01-06,ENG,,,ACTIVE\n`), 'upload.csv');
      expect(upload.status).toBe(202);
      expect(upload.body.status).toBe('QUEUED');

      let status = 'QUEUED';
      for (let i = 0; i < 100 && !status.startsWith('COMPLETED'); i++) {
        await new Promise((r) => setTimeout(r, 100));
        status = (await request(app).get(`/api/imports/${upload.body.id}`).set('Authorization', `Bearer ${hrToken}`)).body.status;
      }
      expect(status).toBe('COMPLETED');
    } finally {
      await worker.stop();
      setImportWorker(null);
    }
  });
});

describe('bounded worker pool', () => {
  it('never runs more than `concurrency` jobs at once, and two pools (two app instances) never share a job', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, () => createJob(`${HEADER}\n`)));
    let running = 0;
    let maxRunning = 0;
    const seen: string[] = [];
    const fake = async (jobId: string) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      seen.push(jobId);
      await new Promise((r) => setTimeout(r, 120));
      running--;
      await pool.query(`UPDATE import_jobs SET status = 'COMPLETED', finished_at = now() WHERE id = $1`, [jobId]);
    };
    const a = new ImportWorkerPool(2, fake, 20);
    const b = new ImportWorkerPool(2, fake, 20);
    a.start();
    b.start();
    for (let i = 0; i < 100 && seen.length < ids.length; i++) await new Promise((r) => setTimeout(r, 50));
    await Promise.all([a.stop(), b.stop()]);

    expect(maxRunning).toBeLessThanOrEqual(4); // 2 per pool
    expect(seen.sort()).toEqual([...ids].sort()); // every job exactly once
  });

  it('re-queues jobs whose worker stopped sending heartbeats', async () => {
    const id = await createJob(`${HEADER}\n`);
    await pool.query(`UPDATE import_jobs SET status = 'PROCESSING', heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [id]);
    const processed: string[] = [];
    const worker = new ImportWorkerPool(1, async (jobId) => { processed.push(jobId); }, 20, 60);
    worker.start();
    for (let i = 0; i < 50 && !processed.length; i++) await new Promise((r) => setTimeout(r, 20));
    await worker.stop();
    expect(processed).toEqual([id]);
  });

  it('never re-queues and re-runs a job it is still running, even if its heartbeat looks stale', async () => {
    const id = await createJob(`${HEADER}\n`);
    let calls = 0;
    const worker = new ImportWorkerPool(2, async (jobId) => {
      calls++;
      // Simulate a slow job whose heartbeat has fallen far behind.
      await pool.query(`UPDATE import_jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [jobId]);
      await new Promise((r) => setTimeout(r, 400)); // many poll cycles (pollMs = 20)
      await pool.query(`UPDATE import_jobs SET status = 'COMPLETED', finished_at = now() WHERE id = $1`, [jobId]);
    }, 20, 60);
    worker.start();
    for (let i = 0; i < 50 && (await job(id)).status !== 'COMPLETED'; i++) await new Promise((r) => setTimeout(r, 20));
    await worker.stop();
    expect(calls).toBe(1);
  });

  it('a slow batch writes the current time as heartbeat, not the time its transaction started', async () => {
    const id = await createJob([HEADER, 'S001,Slow,Batch,slow.batch@example.com,2025-01-06,ENG,,,ACTIVE'].join('\n'));
    const txStarts: Date[] = [];
    const wrapped: any[] = [];
    const realConnect = pool.connect.bind(pool) as (cb?: any) => any;
    // Only the promise form (used by withTransaction) is slowed down; pool.query() uses the callback form.
    const spy = jest.spyOn(pool, 'connect').mockImplementation(((cb?: any) => cb ? realConnect(cb) : (async () => {
      const client = await realConnect();
      const realQuery = client.query.bind(client);
      client.query = async (...args: any[]) => {
        const res = await realQuery(...args);
        if (args[0] === 'BEGIN') {
          txStarts.push((await realQuery('SELECT now() AS t')).rows[0].t);
          await new Promise((r) => setTimeout(r, 1500)); // the batch transaction is slow
        }
        return res;
      };
      wrapped.push(client);
      return client;
    })()) as any);
    try {
      await processImportJob(id, { batchSize: 100 });
    } finally {
      spy.mockRestore();
      for (const c of wrapped) delete c.query; // back to the prototype method
    }
    const j = await job(id);
    expect(j.status).toBe('COMPLETED');
    expect(j.heartbeat_at.getTime()).toBeGreaterThanOrEqual(txStarts[0].getTime() + 1400);
  });
});
