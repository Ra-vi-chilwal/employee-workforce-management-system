import type { Db } from '../db/pool';
import { ForbiddenError, NotFoundError } from './errors';
import { Roles, type AuthUser } from './roles';

export const teamCte = (managerParam: string) => `
  team(id) AS (
    SELECT id FROM employees WHERE manager_id = ${managerParam}
    UNION
    SELECT e.id FROM employees e JOIN team t ON e.manager_id = t.id
  )`;

export async function isInTeam(db: Db, managerId: number, employeeId: number): Promise<boolean> {
  const { rows } = await db.query(
    `WITH RECURSIVE chain(id) AS (
       SELECT manager_id FROM employees WHERE id = $2 AND manager_id IS NOT NULL
       UNION
       SELECT e.manager_id FROM employees e JOIN chain c ON e.id = c.id WHERE e.manager_id IS NOT NULL
     )
     SELECT EXISTS (SELECT 1 FROM chain WHERE id = $1) AS in_team`,
    [managerId, employeeId],
  );
  return rows[0].in_team;
}

export type EmployeeView = 'FULL' | 'MANAGER';

export async function assertCanViewEmployee(db: Db, user: AuthUser, employeeId: number): Promise<EmployeeView> {
  const { rows } = await db.query('SELECT 1 FROM employees WHERE id = $1', [employeeId]);
  if (!rows.length) throw new NotFoundError('Employee');

  if (user.role === Roles.HR_ADMIN || user.employeeId === employeeId) return 'FULL';
  if (user.role === Roles.MANAGER && (await isInTeam(db, user.employeeId, employeeId))) return 'MANAGER';
  throw new ForbiddenError('You can only access your own record or your team', 'OUT_OF_SCOPE');
}
