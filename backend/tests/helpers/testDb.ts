import request from 'supertest';
import type { Express } from 'express';
import { pool } from '../../src/db/pool';
import { runSeed, SEED_EMAILS } from '../../seeds/seed';

export const SEED_PASSWORD = 'Test@12345';

/** Wipes every application table and re-seeds the standard org chart. */
export async function resetDatabase() {
  await pool.query(`
    TRUNCATE employee_audit_log, import_row_results, approval_history, leave_request_steps, leave_requests,
             approval_workflow_steps, approval_workflows, leave_balances, leave_types,
             employee_position_assignments, users, employees, import_jobs, positions, departments, roles
    RESTART IDENTITY CASCADE`);
  await runSeed(process.env.DATABASE_URL, SEED_PASSWORD, true);
}

/** Seeded users by role, for readable tests. */
export const users = {
  hrAdmin: SEED_EMAILS.EMP00001, // Priya - HR_ADMIN, no manager
  hrAdmin2: SEED_EMAILS.EMP00002, // Neha - HR_ADMIN, reports to Priya
  seniorManager: SEED_EMAILS.EMP00003, // Arjun - MANAGER, no manager
  manager: SEED_EMAILS.EMP00004, // Vikram - MANAGER, reports to Arjun
  employee: SEED_EMAILS.EMP00005, // Ananya - reports to Vikram
  employee2: SEED_EMAILS.EMP00006, // Rohan - reports to Vikram
  appEmployee: SEED_EMAILS.EMP00008, // Sameer - reports to Arjun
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
