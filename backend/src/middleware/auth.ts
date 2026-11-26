import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { pool } from '../db/pool';
import { ForbiddenError, UnauthorizedError } from '../common/errors';
import type { AuthUser, Role } from '../common/roles';

interface TokenPayload {
  sub: string; // user id
}

/**
 * Verifies the Bearer JWT, then re-loads the user from the database on every request.
 * That extra lookup is deliberate: a deactivated employee (or a changed role) takes effect
 * immediately instead of when the token expires.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedError();

    let payload: TokenPayload;
    try {
      payload = jwt.verify(header.slice(7), env.JWT_SECRET) as TokenPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired token', 'INVALID_TOKEN');
    }

    const { rows } = await pool.query(
      `SELECT u.id AS user_id, u.role_code, e.id AS employee_id, e.email, e.employment_status
         FROM users u JOIN employees e ON e.id = u.employee_id
        WHERE u.id = $1`,
      [Number(payload.sub)],
    );
    const row = rows[0];
    if (!row) throw new UnauthorizedError('Invalid or expired token', 'INVALID_TOKEN');
    if (row.employment_status !== 'ACTIVE') throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');

    const user: AuthUser = {
      userId: Number(row.user_id),
      employeeId: Number(row.employee_id),
      role: row.role_code as Role,
      email: row.email,
    };
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

/** Coarse role gate. Data-level checks (e.g. "is this employee in my team?") live in the services. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError());
    next();
  };
