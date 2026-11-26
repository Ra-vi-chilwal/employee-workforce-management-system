import type { PoolClient } from 'pg';
import { pool, withTransaction, type Db } from '../../db/pool';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../common/errors';
import { LOCKS } from '../../common/dbErrors';
import type { Department, DepartmentNode } from './departments.schemas';

const SELECT = `
  SELECT d.id, d.code, d.name, d.parent_id, d.is_active, d.version,
         (SELECT count(*) FROM employees e WHERE e.department_id = d.id AND e.employment_status = 'ACTIVE') AS active_employee_count
    FROM departments d`;

const toDto = (r: any): Department => ({
  id: r.id,
  code: r.code,
  name: r.name,
  parentId: r.parent_id,
  isActive: r.is_active,
  activeEmployeeCount: r.active_employee_count,
  version: r.version,
});

export async function listDepartments(includeInactive: boolean): Promise<Department[]> {
  const { rows } = await pool.query(`${SELECT} ${includeInactive ? '' : 'WHERE d.is_active'} ORDER BY d.name`);
  return rows.map(toDto);
}

/** Builds the department forest in memory - departments are a small table. */
export async function getDepartmentTree(includeInactive: boolean): Promise<DepartmentNode[]> {
  const all = await listDepartments(includeInactive);
  const nodes = new Map<number, DepartmentNode>(all.map((d) => [d.id, { ...d, children: [] }]));
  const roots: DepartmentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export async function getDepartment(id: number, db: Db = pool): Promise<Department> {
  const { rows } = await db.query(`${SELECT} WHERE d.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('Department');
  return toDto(rows[0]);
}

async function assertActiveParent(client: PoolClient, parentId: number) {
  const { rows } = await client.query('SELECT is_active FROM departments WHERE id = $1', [parentId]);
  if (!rows[0]) throw new BusinessRuleError('Parent department does not exist', 'INVALID_PARENT');
  if (!rows[0].is_active) throw new BusinessRuleError('Parent department is inactive', 'INVALID_PARENT');
}

/**
 * A department cannot become a child of itself or of one of its own sub-departments.
 * Walk UP from the proposed parent; if we meet the department itself, the move would create a cycle.
 */
async function assertNoDepartmentCycle(client: PoolClient, departmentId: number, newParentId: number) {
  if (departmentId === newParentId) {
    throw new BusinessRuleError('A department cannot be its own parent', 'DEPARTMENT_CYCLE');
  }
  const { rows } = await client.query(
    `WITH RECURSIVE ancestors(id) AS (
       SELECT $1::bigint
       UNION
       SELECT d.parent_id FROM departments d JOIN ancestors a ON d.id = a.id WHERE d.parent_id IS NOT NULL
     )
     SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = $2) AS cycle`,
    [newParentId, departmentId],
  );
  if (rows[0].cycle) {
    throw new BusinessRuleError('A department cannot be moved under one of its own sub-departments', 'DEPARTMENT_CYCLE');
  }
}

export async function createDepartment(input: { code: string; name: string; parentId?: number | null }) {
  return withTransaction(async (client) => {
    if (input.parentId) await assertActiveParent(client, input.parentId);
    const { rows } = await client.query(
      `INSERT INTO departments (code, name, parent_id) VALUES ($1, $2, $3)
       ON CONFLICT ((upper(code))) DO NOTHING RETURNING id`,
      [input.code, input.name, input.parentId ?? null],
    );
    if (!rows[0]) throw new ConflictError(`Department code '${input.code}' already exists`, 'DUPLICATE_DEPARTMENT_CODE');
    return getDepartment(rows[0].id, client);
  });
}

export async function updateDepartment(id: number, input: { name?: string; parentId?: number | null; version?: number }) {
  return withTransaction(async (client) => {
    // Serialize tree restructuring so two concurrent moves can't jointly create a cycle.
    if (input.parentId !== undefined) await client.query('SELECT pg_advisory_xact_lock($1)', [LOCKS.DEPARTMENT_TREE]);

    const { rows } = await client.query('SELECT * FROM departments WHERE id = $1 FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw new NotFoundError('Department');
    if (input.version !== undefined && input.version !== current.version) {
      throw new ConflictError('Department was modified by someone else. Reload and retry.', 'STALE_VERSION');
    }

    if (input.parentId) {
      await assertActiveParent(client, input.parentId);
      await assertNoDepartmentCycle(client, id, input.parentId);
    }

    await client.query(
      `UPDATE departments
          SET name = COALESCE($2, name),
              parent_id = CASE WHEN $3::boolean THEN $4::bigint ELSE parent_id END,
              version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, input.name ?? null, input.parentId !== undefined, input.parentId ?? null],
    );
    return getDepartment(id, client);
  });
}

/** Soft-deactivate. Blocked while the department still has active employees or active sub-departments. */
export async function deactivateDepartment(id: number) {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT is_active FROM departments WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new NotFoundError('Department');
    if (!rows[0].is_active) throw new ConflictError('Department is already inactive', 'ALREADY_INACTIVE');

    const { rows: [usage] } = await client.query(
      `SELECT (SELECT count(*) FROM employees   WHERE department_id = $1 AND employment_status = 'ACTIVE') AS employees,
              (SELECT count(*) FROM departments WHERE parent_id = $1 AND is_active) AS children`,
      [id],
    );
    if (usage.employees > 0 || usage.children > 0) {
      throw new BusinessRuleError(
        `Department cannot be deactivated: it still has ${usage.employees} active employee(s) and ${usage.children} active sub-department(s)`,
        'DEPARTMENT_IN_USE',
        { activeEmployees: usage.employees, activeSubDepartments: usage.children },
      );
    }
    await client.query('UPDATE departments SET is_active = false, version = version + 1, updated_at = now() WHERE id = $1', [id]);
    return getDepartment(id, client);
  });
}

export async function activateDepartment(id: number) {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT parent_id, is_active FROM departments WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new NotFoundError('Department');
    if (rows[0].parent_id) await assertActiveParent(client, rows[0].parent_id);
    await client.query('UPDATE departments SET is_active = true, version = version + 1, updated_at = now() WHERE id = $1', [id]);
    return getDepartment(id, client);
  });
}
