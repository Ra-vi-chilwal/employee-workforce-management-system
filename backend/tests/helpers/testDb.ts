import request from 'supertest';
import type { Express } from 'express';
import { pool } from '../../src/db/pool';
import { runSeed, SEED_EMAILS } from '../../seeds/seed';

export const SEED_PASSWORD = 'Test@12345';

export async function resetDatabase() {
  await pool.query(`
    TRUNCATE employee_audit_log, import_row_results, approval_history, leave_request_steps, leave_requests,
             approval_workflow_steps, approval_workflows, leave_balances, leave_types,
             employee_position_assignments, users, employees, import_jobs, positions, departments, roles
    RESTART IDENTITY CASCADE`);
  await runSeed(process.env.DATABASE_URL, SEED_PASSWORD, true);
}

export const users = {
  hrAdmin: SEED_EMAILS.EMP00001,
  hrAdmin2: SEED_EMAILS.EMP00002,
  seniorManager: SEED_EMAILS.EMP00003,
  manager: SEED_EMAILS.EMP00004,
  employee: SEED_EMAILS.EMP00005,
  employee2: SEED_EMAILS.EMP00006,
  appEmployee: SEED_EMAILS.EMP00008,
};

export async function tokenFor(app: Express, email: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password: SEED_PASSWORD });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token;
}

export async function employeeIdByCode(code: string): Promise<number> {
  const { rows } = await pool.query('SELECT id FROM employees WHERE employee_code = $1', [code]);
  return rows[0].id;
}

export async function closePool() {
  await pool.end();
}
