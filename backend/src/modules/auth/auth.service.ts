import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import { env } from '../../config/env';
import { pool } from '../../db/pool';
import { NotFoundError, UnauthorizedError } from '../../common/errors';
import type { LoginRequest, Me } from './auth.schemas';

// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const ME_SELECT = `
  SELECT u.id AS user_id, u.role_code, u.password_hash,
         e.id AS employee_id, e.employee_code, e.email, e.first_name, e.last_name,
         e.department_id, e.manager_id, e.employment_status
    FROM users u JOIN employees e ON e.id = u.employee_id`;

function toMe(row: any): Me {
  return {
    userId: Number(row.user_id),
    employeeId: Number(row.employee_id),
    employeeCode: row.employee_code,
    role: row.role_code,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    departmentId: Number(row.department_id),
    managerId: row.manager_id === null ? null : Number(row.manager_id),
  };
}

export async function login({ email, password }: LoginRequest) {
  const { rows } = await pool.query(`${ME_SELECT} WHERE lower(e.email) = $1`, [email]);
  const row = rows[0];

  const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');

  // Only revealed after a correct password, so it doesn't leak account state to guessers.
  if (row.employment_status !== 'ACTIVE') throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');

  await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.user_id]);

  const token = jwt.sign({}, env.JWT_SECRET, {
    subject: String(row.user_id),
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  });
  return { token, expiresIn: env.JWT_EXPIRES_IN, user: toMe(row) };
}

export async function getMe(userId: number): Promise<Me> {
  const { rows } = await pool.query(`${ME_SELECT} WHERE u.id = $1`, [userId]);
  if (!rows[0]) throw new NotFoundError('User');
  return toMe(rows[0]);
}
