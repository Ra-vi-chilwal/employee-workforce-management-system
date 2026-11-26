import type { PoolClient } from 'pg';
import { pool, withTransaction, type Db } from '../../db/pool';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../common/errors';
import { isPgError, LOCKS, PG } from '../../common/dbErrors';
import { assertCanViewEmployee } from '../../common/access';
import { writeEmployeeAudit } from '../../common/audit';
import { toPage } from '../../common/validation';
import type { AuthUser } from '../../common/roles';

const POSITION_SELECT = `
  SELECT p.id, p.code, p.title, p.reports_to_position_id, p.is_active, p.version,
         d.id AS dept_id, d.code AS dept_code, d.name AS dept_name,
         a.start_date AS held_since, e.id AS holder_id, e.employee_code AS holder_code,
         e.first_name || ' ' || e.last_name AS holder_name
    FROM positions p
    JOIN departments d ON d.id = p.department_id
    LEFT JOIN employee_position_assignments a ON a.position_id = p.id AND a.end_date IS NULL
    LEFT JOIN employees e ON e.id = a.employee_id`;

const toPosition = (r: any) => ({
  id: r.id,
  code: r.code,
  title: r.title,
  department: { id: r.dept_id, code: r.dept_code, name: r.dept_name },
  reportsToPositionId: r.reports_to_position_id,
  isActive: r.is_active,
  isVacant: r.holder_id === null,
  holder: r.holder_id === null ? null : { id: r.holder_id, employeeCode: r.holder_code, name: r.holder_name, since: r.held_since },
  version: r.version,
});

const ASSIGNMENT_SELECT = `
  SELECT a.id, a.start_date, a.end_date, a.end_reason, a.created_at,
         e.id AS emp_id, e.employee_code, e.first_name || ' ' || e.last_name AS emp_name,
         p.id AS pos_id, p.code AS pos_code, p.title AS pos_title,
         ab.first_name || ' ' || ab.last_name AS assigned_by_name
    FROM employee_position_assignments a
    JOIN employees e ON e.id = a.employee_id
    JOIN positions p ON p.id = a.position_id
    LEFT JOIN employees ab ON ab.id = a.assigned_by`;

const toAssignment = (r: any) => ({
  id: r.id,
  employee: { id: r.emp_id, employeeCode: r.employee_code, name: r.emp_name },
  position: { id: r.pos_id, code: r.pos_code, title: r.pos_title },
  startDate: r.start_date,
  endDate: r.end_date,
  isActive: r.end_date === null,
  endReason: r.end_reason,
  assignedBy: r.assigned_by_name,
  createdAt: r.created_at.toISOString(),
});

export async function listPositions(q: {
  q?: string; departmentId?: number; vacant?: 'true' | 'false'; includeInactive: 'true' | 'false'; page: number; pageSize: number;
}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.includeInactive !== 'true') where.push('p.is_active');
  if (q.departmentId) { params.push(q.departmentId); where.push(`p.department_id = $${params.length}`); }
  if (q.vacant === 'true') where.push('a.id IS NULL');
  if (q.vacant === 'false') where.push('a.id IS NOT NULL');
  if (q.q) { params.push(`%${q.q}%`); where.push(`(p.code ILIKE $${params.length} OR p.title ILIKE $${params.length})`); }

  params.push(q.pageSize, (q.page - 1) * q.pageSize);
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER() AS total FROM (${POSITION_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}) x
     ORDER BY code LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return toPage(rows.map(toPosition), rows[0]?.total ?? 0, q.page, q.pageSize);
}

export async function getPosition(id: number, db: Db = pool) {
  const { rows } = await db.query(`${POSITION_SELECT} WHERE p.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('Position');
  return toPosition(rows[0]);
}

async function assertActiveDepartment(db: Db, departmentId: number) {
  const { rows } = await db.query('SELECT is_active FROM departments WHERE id = $1', [departmentId]);
  if (!rows[0]?.is_active) throw new BusinessRuleError('Department does not exist or is inactive', 'INVALID_DEPARTMENT');
}

async function assertNoPositionCycle(client: PoolClient, positionId: number, reportsTo: number) {
  if (positionId === reportsTo) throw new BusinessRuleError('A position cannot report to itself', 'POSITION_CYCLE');
  const { rows } = await client.query(
    `WITH RECURSIVE up(id) AS (
       SELECT $1::bigint
       UNION
       SELECT p.reports_to_position_id FROM positions p JOIN up ON p.id = up.id WHERE p.reports_to_position_id IS NOT NULL
     ) SELECT EXISTS (SELECT 1 FROM up WHERE id = $2) AS cycle`,
    [reportsTo, positionId],
  );
  if (rows[0].cycle) throw new BusinessRuleError('This reporting position would create a circular chain', 'POSITION_CYCLE');
}

export async function createPosition(input: { code: string; title: string; departmentId: number; reportsToPositionId?: number | null }) {
  return withTransaction(async (client) => {
    await assertActiveDepartment(client, input.departmentId);
    if (input.reportsToPositionId) await getPosition(input.reportsToPositionId, client);
    const { rows } = await client.query(
      `INSERT INTO positions (code, title, department_id, reports_to_position_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT ((upper(code))) DO NOTHING RETURNING id`,
      [input.code, input.title, input.departmentId, input.reportsToPositionId ?? null],
    );
    if (!rows[0]) throw new ConflictError(`Position code '${input.code}' already exists`, 'DUPLICATE_POSITION_CODE');
    return getPosition(rows[0].id, client);
  });
}

export async function updatePosition(
  id: number,
  input: { title?: string; departmentId?: number; reportsToPositionId?: number | null; isActive?: boolean; version?: number },
) {
  return withTransaction(async (client) => {
    if (input.reportsToPositionId) await client.query('SELECT pg_advisory_xact_lock($1)', [LOCKS.POSITION_TREE]);
    const { rows } = await client.query('SELECT * FROM positions WHERE id = $1 FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw new NotFoundError('Position');
    if (input.version !== undefined && input.version !== current.version) {
      throw new ConflictError('Position was modified by someone else. Reload and retry.', 'STALE_VERSION');
    }
    if (input.departmentId) await assertActiveDepartment(client, input.departmentId);
    if (input.reportsToPositionId) await assertNoPositionCycle(client, id, input.reportsToPositionId);
    if (input.isActive === false) {
      const { rows: occ } = await client.query('SELECT 1 FROM employee_position_assignments WHERE position_id = $1 AND end_date IS NULL', [id]);
      if (occ.length) throw new BusinessRuleError('End the current assignment before deactivating the position', 'POSITION_OCCUPIED');
    }
    await client.query(
      `UPDATE positions SET
         title = COALESCE($2, title),
         department_id = COALESCE($3, department_id),
         reports_to_position_id = CASE WHEN $4::boolean THEN $5::bigint ELSE reports_to_position_id END,
         is_active = COALESCE($6, is_active),
         version = version + 1, updated_at = now()
       WHERE id = $1`,
      [id, input.title ?? null, input.departmentId ?? null, input.reportsToPositionId !== undefined, input.reportsToPositionId ?? null, input.isActive ?? null],
    );
    return getPosition(id, client);
  });
}

/**
 * Assign an employee to a position, inside the caller's transaction.
 *
 * Concurrency strategy (two layers):
 *  1. Pessimistic lock: SELECT ... FOR UPDATE on the position row (and the employee row).
 *     Two HR admins assigning the same vacant position are serialized here; the second one
 *     waits, then sees the position is occupied and gets a 409.
 *  2. Database guarantee: partial unique indexes on employee_position_assignments
 *     (position_id / employee_id WHERE end_date IS NULL). Even a code path that forgot the lock
 *     (or a bulk import) cannot produce two active assignments; the violation is mapped to 409.
 *
 * The employee's previous active assignment is ended in the same transaction (end = start - 1 day).
 */
export async function assignPositionInTx(
  client: PoolClient,
  args: { positionId: number; employeeId: number; startDate: string; actorId: number | null },
) {
  const { positionId, employeeId, startDate, actorId } = args;

  const { rows: [position] } = await client.query('SELECT id, code, is_active FROM positions WHERE id = $1 FOR UPDATE', [positionId]);
  if (!position) throw new NotFoundError('Position');
  if (!position.is_active) throw new BusinessRuleError('Position is inactive', 'POSITION_INACTIVE');

  const { rows: [employee] } = await client.query('SELECT id, employment_status FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
  if (!employee) throw new NotFoundError('Employee');
  if (employee.employment_status !== 'ACTIVE') throw new BusinessRuleError('Only active employees can be assigned to a position', 'EMPLOYEE_INACTIVE');

  const { rows: [occupant] } = await client.query(
    `SELECT a.employee_id, e.employee_code FROM employee_position_assignments a JOIN employees e ON e.id = a.employee_id
      WHERE a.position_id = $1 AND a.end_date IS NULL`,
    [positionId],
  );
  if (occupant) {
    if (occupant.employee_id === employeeId) throw new ConflictError('Employee already holds this position', 'ALREADY_ASSIGNED');
    throw new ConflictError(`Position ${position.code} is already held by ${occupant.employee_code}`, 'POSITION_OCCUPIED');
  }

  // End the employee's current assignment (if any) the day before the new one starts.
  const { rows: [previous] } = await client.query(
    'SELECT id, start_date FROM employee_position_assignments WHERE employee_id = $1 AND end_date IS NULL',
    [employeeId],
  );
  if (previous) {
    if (startDate <= previous.start_date) {
      throw new BusinessRuleError(`Start date must be after the current assignment's start date (${previous.start_date})`, 'INVALID_START_DATE');
    }
    await client.query(
      `UPDATE employee_position_assignments
          SET end_date = $2::date - 1, ended_by = $3, end_reason = 'Reassigned to another position'
        WHERE id = $1`,
      [previous.id, startDate, actorId],
    );
  }

  try {
    const { rows: [created] } = await client.query(
      `INSERT INTO employee_position_assignments (employee_id, position_id, start_date, assigned_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [employeeId, positionId, startDate, actorId],
    );
    await writeEmployeeAudit(client, employeeId, actorId, 'POSITION_ASSIGNED', { positionId, positionCode: position.code, startDate });
    return created.id as number;
  } catch (err) {
    if (isPgError(err, PG.UNIQUE_VIOLATION, 'epa_one_active_per_position')) {
      throw new ConflictError(`Position ${position.code} was just assigned to someone else`, 'POSITION_OCCUPIED');
    }
    if (isPgError(err, PG.UNIQUE_VIOLATION, 'epa_one_active_per_employee')) {
      throw new ConflictError('Employee was just assigned to another position', 'EMPLOYEE_ALREADY_ASSIGNED');
    }
    throw err;
  }
}

export async function assignPosition(positionId: number, employeeId: number, startDate: string, actorId: number) {
  const id = await withTransaction((client) => assignPositionInTx(client, { positionId, employeeId, startDate, actorId }));
  return getAssignment(id);
}

/** Ends the employee's active assignment (used by deactivation), if there is one. */
export async function endActiveAssignmentOfEmployee(client: PoolClient, employeeId: number, endDate: string, actorId: number | null, reason: string) {
  const { rows } = await client.query(
    `UPDATE employee_position_assignments
        SET end_date = GREATEST($2::date, start_date), ended_by = $3, end_reason = $4
      WHERE employee_id = $1 AND end_date IS NULL
      RETURNING id, position_id`,
    [employeeId, endDate, actorId, reason],
  );
  if (rows[0]) await writeEmployeeAudit(client, employeeId, actorId, 'POSITION_ENDED', { positionId: rows[0].position_id, endDate, reason });
}

export async function endAssignment(assignmentId: number, endDate: string, reason: string | undefined, actorId: number) {
  await withTransaction(async (client) => {
    const { rows: [a] } = await client.query('SELECT * FROM employee_position_assignments WHERE id = $1 FOR UPDATE', [assignmentId]);
    if (!a) throw new NotFoundError('Assignment');
    if (a.end_date !== null) throw new ConflictError('Assignment has already ended', 'ASSIGNMENT_ALREADY_ENDED');
    if (endDate < a.start_date) throw new BusinessRuleError(`End date cannot be before the start date (${a.start_date})`, 'INVALID_END_DATE');
    await client.query(
      'UPDATE employee_position_assignments SET end_date = $2, ended_by = $3, end_reason = $4 WHERE id = $1',
      [assignmentId, endDate, actorId, reason ?? 'Assignment ended'],
    );
    await writeEmployeeAudit(client, a.employee_id, actorId, 'POSITION_ENDED', { positionId: a.position_id, endDate, reason });
  });
  return getAssignment(assignmentId);
}

export async function getAssignment(id: number) {
  const { rows } = await pool.query(`${ASSIGNMENT_SELECT} WHERE a.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('Assignment');
  return toAssignment(rows[0]);
}

export async function positionHistory(positionId: number) {
  await getPosition(positionId);
  const { rows } = await pool.query(`${ASSIGNMENT_SELECT} WHERE a.position_id = $1 ORDER BY a.start_date DESC, a.id DESC`, [positionId]);
  return rows.map(toAssignment);
}

export async function employeePositionHistory(user: AuthUser, employeeId: number) {
  await assertCanViewEmployee(pool, user, employeeId);
  const { rows } = await pool.query(`${ASSIGNMENT_SELECT} WHERE a.employee_id = $1 ORDER BY a.start_date DESC, a.id DESC`, [employeeId]);
  return rows.map(toAssignment);
}
