import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { pool, withTransaction, type Db } from '../../db/pool';
import { AppError, BusinessRuleError, ConflictError, NotFoundError } from '../../common/errors';
import { isPgError, PG } from '../../common/dbErrors';
import { assertCanViewEmployee, teamCte, type EmployeeView } from '../../common/access';
import { diff, writeEmployeeAudit } from '../../common/audit';
import { todayIso, toPage } from '../../common/validation';
import { Roles, type AuthUser } from '../../common/roles';
import { assertValidManager, lockHierarchy, setManagerInTx } from '../hierarchy/hierarchy.service';
import { assignPositionInTx, endActiveAssignmentOfEmployee } from '../positions/positions.service';
import { cancelPendingRequestsOf, reassignApprovalsOf } from '../leave/leave.service';
import { RESTRICTED_FIELDS, SELF_SERVICE_FIELDS, SORTABLE } from './employees.schemas';

/** camelCase API field -> column, for every field that can be written through PATCH. */
const COLUMN: Record<string, string> = {
  firstName: 'first_name',
  lastName: 'last_name',
  email: 'email',
  dateOfJoining: 'date_of_joining',
  departmentId: 'department_id',
  phone: 'phone',
  homeAddress: 'home_address',
  dateOfBirth: 'date_of_birth',
  personalEmail: 'personal_email',
  emergencyContactName: 'emergency_contact_name',
  emergencyContactPhone: 'emergency_contact_phone',
};

const EMPLOYEE_SELECT = `
  SELECT e.*, d.code AS dept_code, d.name AS dept_name,
         m.employee_code AS mgr_code, m.first_name || ' ' || m.last_name AS mgr_name,
         p.id AS pos_id, p.code AS pos_code, p.title AS pos_title,
         u.role_code
    FROM employees e
    JOIN departments d ON d.id = e.department_id
    LEFT JOIN employees m ON m.id = e.manager_id
    LEFT JOIN employee_position_assignments a ON a.employee_id = e.id AND a.end_date IS NULL
    LEFT JOIN positions p ON p.id = a.position_id
    LEFT JOIN users u ON u.employee_id = e.id`;

export function toEmployeeDto(r: any, view: EmployeeView) {
  const dto: Record<string, unknown> = {
    id: r.id,
    employeeCode: r.employee_code,
    firstName: r.first_name,
    lastName: r.last_name,
    email: r.email,
    phone: r.phone,
    dateOfJoining: r.date_of_joining,
    employmentStatus: r.employment_status,
    department: { id: r.department_id, code: r.dept_code, name: r.dept_name },
    manager: r.manager_id ? { id: r.manager_id, employeeCode: r.mgr_code, name: r.mgr_name } : null,
    position: r.pos_id ? { id: r.pos_id, code: r.pos_code, title: r.pos_title } : null,
    role: r.role_code ?? null,
    homeAddress: r.home_address,
    dateOfBirth: r.date_of_birth,
    personalEmail: r.personal_email,
    emergencyContactName: r.emergency_contact_name,
    emergencyContactPhone: r.emergency_contact_phone,
    deactivatedAt: r.deactivated_at ? r.deactivated_at.toISOString() : null,
    version: r.version,
  };
  if (view === 'MANAGER') for (const f of RESTRICTED_FIELDS) delete dto[f];
  return dto;
}

async function loadEmployeeRow(db: Db, id: number) {
  const { rows } = await db.query(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('Employee');
  return rows[0];
}

function mapUniqueViolation(err: unknown): never {
  if (isPgError(err, PG.UNIQUE_VIOLATION, 'employees_code_uq')) throw new ConflictError('Employee ID already exists', 'DUPLICATE_EMPLOYEE_CODE');
  if (isPgError(err, PG.UNIQUE_VIOLATION, 'employees_email_uq')) throw new ConflictError('Email is already used by another employee', 'DUPLICATE_EMAIL');
  throw err;
}

async function assertActiveDepartment(db: Db, departmentId: number) {
  const { rows } = await db.query('SELECT is_active FROM departments WHERE id = $1', [departmentId]);
  if (!rows[0]) throw new BusinessRuleError('Department does not exist', 'INVALID_DEPARTMENT');
  if (!rows[0].is_active) throw new BusinessRuleError('Department is inactive', 'INVALID_DEPARTMENT');
}

// ---------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------

/**
 * Role-scoped listing with server-side search, filter, sort and pagination.
 *   HR       -> whole organization
 *   Manager  -> themself + direct and indirect reports
 *   Employee -> only their own record
 */
export async function listEmployees(
  user: AuthUser,
  q: { q?: string; departmentId?: number; status?: string; sortBy: keyof typeof SORTABLE; sortDir: 'asc' | 'desc'; page: number; pageSize: number },
) {
  const params: unknown[] = [];
  const where: string[] = [];
  let cte = '';

  if (user.role === Roles.MANAGER) {
    params.push(user.employeeId);
    cte = `WITH RECURSIVE ${teamCte('$1')}`;
    where.push('(e.id IN (SELECT id FROM team) OR e.id = $1)');
  } else if (user.role === Roles.EMPLOYEE) {
    params.push(user.employeeId);
    where.push('e.id = $1');
  }
  if (q.q) {
    params.push(`%${q.q}%`);
    // Matches the trigram GIN index expression employees_search_trgm_idx.
    where.push(`(e.first_name || ' ' || e.last_name || ' ' || e.email || ' ' || e.employee_code) ILIKE $${params.length}`);
  }
  if (q.departmentId) { params.push(q.departmentId); where.push(`e.department_id = $${params.length}`); }
  if (q.status) { params.push(q.status); where.push(`e.employment_status = $${params.length}`); }

  const orderBy = `${SORTABLE[q.sortBy]} ${q.sortDir === 'desc' ? 'DESC' : 'ASC'}, e.id`;
  params.push(q.pageSize, (q.page - 1) * q.pageSize);

  const { rows } = await pool.query(
    `${cte} ${EMPLOYEE_SELECT.replace('SELECT e.*', 'SELECT e.*, count(*) OVER() AS total')}
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const view: EmployeeView = user.role === Roles.MANAGER ? 'MANAGER' : 'FULL';
  // A manager sees their own record in full.
  const items = rows.map((r) => toEmployeeDto(r, r.id === user.employeeId ? 'FULL' : view));
  return toPage(items, rows[0]?.total ?? 0, q.page, q.pageSize);
}

export async function getEmployee(user: AuthUser, id: number) {
  const view = await assertCanViewEmployee(pool, user, id);
  return toEmployeeDto(await loadEmployeeRow(pool, id), view);
}

export async function getAuditTrail(id: number) {
  await loadEmployeeRow(pool, id);
  const { rows } = await pool.query(
    `SELECT l.id, l.action, l.changes, l.created_at, a.first_name || ' ' || a.last_name AS actor_name
       FROM employee_audit_log l LEFT JOIN employees a ON a.id = l.actor_id
      WHERE l.employee_id = $1 ORDER BY l.created_at DESC, l.id DESC`,
    [id],
  );
  return rows.map((r) => ({ id: r.id, action: r.action, changes: r.changes, actor: r.actor_name, at: r.created_at.toISOString() }));
}

// ---------------------------------------------------------------------------------------
// Writes (HR)
// ---------------------------------------------------------------------------------------

export async function createEmployee(actor: AuthUser, input: any) {
  if (input.employmentStatus === 'INACTIVE' && (input.positionId || input.account)) {
    throw new BusinessRuleError('An inactive employee cannot hold a position or have a login', 'INACTIVE_EMPLOYEE');
  }
  try {
    const id = await withTransaction(async (client) => {
      if (input.managerId) {
        await lockHierarchy(client);
        await assertValidManager(client, null, input.managerId);
      }
      await assertActiveDepartment(client, input.departmentId);

      const { rows: [created] } = await client.query(
        `INSERT INTO employees (employee_code, first_name, last_name, email, date_of_joining, department_id, manager_id,
                                employment_status, deactivated_at, phone, home_address, date_of_birth, personal_email,
                                emergency_contact_name, emergency_contact_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::varchar, CASE WHEN $8::varchar = 'INACTIVE' THEN now() END, $9,$10,$11,$12,$13,$14)
         RETURNING id`,
        [input.employeeCode, input.firstName, input.lastName, input.email, input.dateOfJoining, input.departmentId,
          input.managerId ?? null, input.employmentStatus, input.phone ?? null, input.homeAddress ?? null,
          input.dateOfBirth ?? null, input.personalEmail ?? null, input.emergencyContactName ?? null, input.emergencyContactPhone ?? null],
      );

      if (input.positionId) {
        await assignPositionInTx(client, { positionId: input.positionId, employeeId: created.id, startDate: input.dateOfJoining, actorId: actor.employeeId });
      }
      if (input.account) {
        const hash = await bcrypt.hash(input.account.password, 10);
        await client.query('INSERT INTO users (employee_id, role_code, password_hash) VALUES ($1, $2, $3)', [created.id, input.account.role, hash]);
      }
      const { account: _omit, ...audited } = input;
      await writeEmployeeAudit(client, created.id, actor.employeeId, 'CREATED', audited);
      return created.id as number;
    });
    return toEmployeeDto(await loadEmployeeRow(pool, id), 'FULL');
  } catch (err) {
    mapUniqueViolation(err);
  }
}

export async function updateEmployee(actor: AuthUser, id: number, input: any) {
  try {
    await withTransaction(async (client) => {
      if (input.managerId !== undefined) await lockHierarchy(client); // lock order: hierarchy lock, then rows

      const { rows: [current] } = await client.query('SELECT * FROM employees WHERE id = $1 FOR UPDATE', [id]);
      if (!current) throw new NotFoundError('Employee');
      if (current.version !== input.version) {
        throw new ConflictError('This employee was modified by someone else. Reload and retry.', 'STALE_VERSION', { currentVersion: current.version });
      }
      if (current.employment_status !== 'ACTIVE' && (input.positionId || input.managerId)) {
        throw new BusinessRuleError('Reactivate the employee before changing position or manager', 'EMPLOYEE_INACTIVE');
      }
      if (input.departmentId !== undefined && input.departmentId !== current.department_id) {
        await assertActiveDepartment(client, input.departmentId);
      }

      // Plain column updates.
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [field, column] of Object.entries(COLUMN)) {
        if (input[field] === undefined) continue;
        before[field] = current[column];
        after[field] = input[field];
        params.push(input[field]);
        sets.push(`${column} = $${params.length}`);
      }
      if (sets.length) {
        await client.query(`UPDATE employees SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, params);
      }

      if (input.managerId !== undefined) await setManagerInTx(client, id, input.managerId, actor.employeeId);

      if (input.positionId !== undefined) {
        if (input.positionId === null) {
          await endActiveAssignmentOfEmployee(client, id, input.positionStartDate ?? todayIso(), actor.employeeId, 'Removed from position');
        } else {
          const { rows: [active] } = await client.query(
            'SELECT position_id FROM employee_position_assignments WHERE employee_id = $1 AND end_date IS NULL', [id]);
          if (active?.position_id !== input.positionId) {
            await assignPositionInTx(client, {
              positionId: input.positionId, employeeId: id, startDate: input.positionStartDate ?? todayIso(), actorId: actor.employeeId,
            });
          }
        }
      }

      if (input.role !== undefined) {
        const { rowCount } = await client.query(
          'UPDATE users SET role_code = $2 WHERE employee_id = $1 AND role_code <> $2', [id, input.role]);
        const { rows: hasUser } = await client.query('SELECT 1 FROM users WHERE employee_id = $1', [id]);
        if (!hasUser.length) throw new BusinessRuleError('This employee has no login account to assign a role to', 'NO_ACCOUNT');
        if (rowCount) await writeEmployeeAudit(client, id, actor.employeeId, 'ROLE_CHANGED', { to: input.role });
      }

      const changes = diff(before, after);
      if (Object.keys(changes).length) await writeEmployeeAudit(client, id, actor.employeeId, 'UPDATED', changes);
    });
  } catch (err) {
    mapUniqueViolation(err);
  }
  return toEmployeeDto(await loadEmployeeRow(pool, id), 'FULL');
}

/**
 * Self-service: only SELF_SERVICE_FIELDS. Any other key is rejected with 422 FIELD_NOT_EDITABLE
 * (checked here explicitly so the message names the offending fields).
 */
export function assertOnlySelfServiceFields(body: Record<string, unknown>) {
  const forbidden = Object.keys(body ?? {}).filter((k) => !(SELF_SERVICE_FIELDS as readonly string[]).includes(k));
  if (forbidden.length) {
    throw new AppError(422, 'FIELD_NOT_EDITABLE', `These fields cannot be changed through self-service: ${forbidden.join(', ')}`, {
      fields: forbidden, allowed: SELF_SERVICE_FIELDS,
    });
  }
}

export async function updateSelf(user: AuthUser, input: Record<string, unknown>) {
  await withTransaction(async (client) => {
    const { rows: [current] } = await client.query('SELECT * FROM employees WHERE id = $1 FOR UPDATE', [user.employeeId]);
    const before: Record<string, unknown> = {};
    const sets: string[] = [];
    const params: unknown[] = [user.employeeId];
    for (const field of SELF_SERVICE_FIELDS) {
      if (input[field] === undefined) continue;
      before[field] = current[COLUMN[field]];
      params.push(input[field]);
      sets.push(`${COLUMN[field]} = $${params.length}`);
    }
    if (!sets.length) return;
    await client.query(`UPDATE employees SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, params);
    await writeEmployeeAudit(client, user.employeeId, user.employeeId, 'SELF_UPDATED', diff(before, input));
  });
  return toEmployeeDto(await loadEmployeeRow(pool, user.employeeId), 'FULL');
}

/**
 * Deactivation is a soft delete, done atomically:
 *  1. direct reports move up to the deactivated employee's own manager (or become top-level);
 *  2. the active position assignment is ended today (history kept);
 *  3. open approval steps assigned to them are re-routed to their manager, or to HR;
 *  4. their own pending leave requests are cancelled and pending days released;
 *  5. status -> INACTIVE: login is refused and existing tokens stop working immediately.
 * Leave history, assignments and approval history are all preserved.
 */
export async function deactivateEmployee(actor: AuthUser, id: number) {
  if (id === actor.employeeId) throw new BusinessRuleError('You cannot deactivate your own account', 'SELF_DEACTIVATION');

  const summary = await withTransaction(async (client: PoolClient) => {
    await lockHierarchy(client);
    const { rows: [emp] } = await client.query('SELECT * FROM employees WHERE id = $1 FOR UPDATE', [id]);
    if (!emp) throw new NotFoundError('Employee');
    if (emp.employment_status === 'INACTIVE') throw new ConflictError('Employee is already inactive', 'ALREADY_INACTIVE');

    const { rows: [mgr] } = emp.manager_id
      ? await client.query('SELECT id, employment_status FROM employees WHERE id = $1', [emp.manager_id])
      : { rows: [] as any[] };
    const replacement: number | null = mgr?.employment_status === 'ACTIVE' ? mgr.id : null;

    const { rows: reports } = await client.query(
      `UPDATE employees SET manager_id = $2, version = version + 1, updated_at = now() WHERE manager_id = $1 RETURNING id`,
      [id, replacement],
    );
    for (const r of reports) {
      await writeEmployeeAudit(client, r.id, actor.employeeId, 'MANAGER_CHANGED', { from: id, to: replacement, reason: 'Previous manager deactivated' });
    }

    await endActiveAssignmentOfEmployee(client, id, todayIso(), actor.employeeId, 'Employee deactivated');
    const approvalsReassigned = await reassignApprovalsOf(client, id, replacement, actor.employeeId);
    const requestsCancelled = await cancelPendingRequestsOf(client, id, actor.employeeId);

    await client.query(
      `UPDATE employees SET employment_status = 'INACTIVE', deactivated_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
      [id],
    );
    const result = { reportsReassignedTo: replacement, reportsReassigned: reports.length, approvalsReassigned, requestsCancelled };
    await writeEmployeeAudit(client, id, actor.employeeId, 'DEACTIVATED', result);
    return result;
  });
  return { employee: toEmployeeDto(await loadEmployeeRow(pool, id), 'FULL'), summary };
}

export async function activateEmployee(actor: AuthUser, id: number) {
  await withTransaction(async (client) => {
    const { rows: [emp] } = await client.query('SELECT * FROM employees WHERE id = $1 FOR UPDATE', [id]);
    if (!emp) throw new NotFoundError('Employee');
    if (emp.employment_status === 'ACTIVE') throw new ConflictError('Employee is already active', 'ALREADY_ACTIVE');
    await assertActiveDepartment(client, emp.department_id);
    // Keep the old manager only if they are still active.
    await client.query(
      `UPDATE employees e SET employment_status = 'ACTIVE', deactivated_at = NULL, version = version + 1, updated_at = now(),
              manager_id = CASE WHEN EXISTS (SELECT 1 FROM employees m WHERE m.id = e.manager_id AND m.employment_status = 'ACTIVE')
                                THEN e.manager_id END
        WHERE id = $1`,
      [id],
    );
    await writeEmployeeAudit(client, id, actor.employeeId, 'ACTIVATED', {});
  });
  return toEmployeeDto(await loadEmployeeRow(pool, id), 'FULL');
}
