import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { pool } from '../../src/db/pool';
import { tokenFor } from './testDb';

export const app: Express = createApp();

/** Small authenticated client: as(token).get('/api/...') */
export function as(token: string) {
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  return {
    get: (url: string) => auth(request(app).get(url)),
    post: (url: string, body?: object) => auth(request(app).post(url)).send(body ?? {}),
    put: (url: string, body?: object) => auth(request(app).put(url)).send(body ?? {}),
    patch: (url: string, body?: object) => auth(request(app).patch(url)).send(body ?? {}),
  };
}

export async function login(email: string) {
  return as(await tokenFor(app, email));
}

export async function idOf(table: 'employees' | 'departments' | 'positions', code: string): Promise<number> {
  const column = table === 'employees' ? 'employee_code' : 'code';
  const { rows } = await pool.query(`SELECT id FROM ${table} WHERE upper(${column}) = upper($1)`, [code]);
  if (!rows[0]) throw new Error(`${table} ${code} not found`);
  return rows[0].id;
}

/** Insert N plain active employees directly (fast fixture for concurrency tests). */
export async function insertEmployees(n: number, prefix: string): Promise<number[]> {
  const { rows: [dept] } = await pool.query(`SELECT id FROM departments WHERE code = 'ENG'`);
  const ids: number[] = [];
  for (let i = 1; i <= n; i++) {
    const { rows } = await pool.query(
      `INSERT INTO employees (employee_code, first_name, last_name, email, date_of_joining, department_id)
       VALUES ($1, 'Test', $2, $3, '2024-01-01', $4) RETURNING id`,
      [`${prefix}${i}`, `User${i}`, `${prefix.toLowerCase()}${i}@test.local`, dept.id],
    );
    ids.push(rows[0].id);
  }
  return ids;
}
