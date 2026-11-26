import type { PoolClient } from 'pg';
import { pool, withTransaction } from '../../db/pool';
import { BusinessRuleError, ForbiddenError, NotFoundError } from '../../common/errors';
import { LOCKS } from '../../common/dbErrors';
import { assertCanViewEmployee } from '../../common/access';
import { writeEmployeeAudit } from '../../common/audit';
import { Roles, type AuthUser } from '../../common/roles';

/**
 * CYCLE DETECTION
 * ---------------
 * Setting manager(E) = M creates a cycle iff E is already an ancestor of M (or E = M).
 * So we walk UP the chain from M with a recursive CTE (O(depth), uses employees_manager_idx / PK)
 * and check whether E appears. This covers:
 *   self     A -> A            (E = M)
 *   direct   A -> B, B -> A    (E is M's manager)
 *   indirect A -> B -> C -> A  (E is a further ancestor of M)
 *
 * RACE SAFETY
 * -----------
 * Two individually-valid concurrent changes can jointly form a cycle (T1: A->B while T2: B->A;
 * each checks a snapshot where the other hasn't happened). All reporting-line changes therefore
 * take a transaction-scoped advisory lock first, so validation + update run one at a time.
 * Reporting changes are rare admin actions, so a global lock costs nothing in practice.
 */
export async function lockHierarchy(client: PoolClient) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [LOCKS.REPORTING_HIERARCHY]);
}

export async function assertValidManager(client: PoolClient, employeeId: number | null, managerId: number) {
  if (employeeId !== null && employeeId === managerId) {
    throw new BusinessRuleError('An employee cannot report to themselves', 'SELF_REPORTING');
  }
  const { rows: [manager] } = await client.query('SELECT id, employment_status FROM employees WHERE id = $1', [managerId]);
  if (!manager) throw new BusinessRuleError('Manager does not exist', 'INVALID_MANAGER');
  if (manager.employment_status !== 'ACTIVE') throw new BusinessRuleError('Only active employees can be assigned as managers', 'INACTIVE_MANAGER');
  if (employeeId === null) return; // a brand-new employee has no reports, so it cannot close a loop

  const { rows } = await client.query(
    `WITH RECURSIVE chain(id, depth) AS (
       SELECT id, 0 FROM employees WHERE id = $1
       UNION ALL
       SELECT e.manager_id, c.depth + 1 FROM employees e JOIN chain c ON e.id = c.id
        WHERE e.manager_id IS NOT NULL AND c.depth < 1000
     )
     SELECT array_agg(id ORDER BY depth) AS path, bool_or(id = $2) AS cycle FROM chain`,
    [managerId, employeeId],
  );
  if (rows[0].cycle) {
    throw new BusinessRuleError(
      'This change would create a circular reporting relationship',
      'CIRCULAR_REPORTING',
      { managerChain: (rows[0].path as string[]).map(Number) },
    );
  }
}

/** Set/clear the manager inside the caller's transaction (caller must hold the hierarchy lock). */
export async function setManagerInTx(client: PoolClient, employeeId: number, managerId: number | null, actorId: number | null) {
  const { rows: [emp] } = await client.query('SELECT manager_id FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
  if (!emp) throw new NotFoundError('Employee');
  if (managerId !== null) await assertValidManager(client, employeeId, managerId);
  if (emp.manager_id === managerId) return;
  await client.query('UPDATE employees SET manager_id = $2, version = version + 1, updated_at = now() WHERE id = $1', [employeeId, managerId]);
  await writeEmployeeAudit(client, employeeId, actorId, 'MANAGER_CHANGED', { from: emp.manager_id, to: managerId });
}

export async function changeManager(employeeId: number, managerId: number | null, actorId: number) {
  await withTransaction(async (client) => {
    await lockHierarchy(client);
    await setManagerInTx(client, employeeId, managerId, actorId);
  });
}

// ---------------------------------------------------------------------------------------
// Read APIs
// ---------------------------------------------------------------------------------------

export interface OrgNode {
  id: number;
  employeeCode: string;
  name: string;
  email: string;
  status: string;
  positionTitle: string | null;
  departmentName: string;
  managerId: number | null;
  depth?: number;
  children: OrgNode[];
}

const NODE_COLUMNS = `
  e.id, e.employee_code, e.first_name || ' ' || e.last_name AS name, e.email, e.employment_status, e.manager_id,
  d.name AS department_name,
  (SELECT p.title FROM employee_position_assignments a JOIN positions p ON p.id = a.position_id
    WHERE a.employee_id = e.id AND a.end_date IS NULL) AS position_title`;

const toNode = (r: any): OrgNode => ({
  id: r.id,
  employeeCode: r.employee_code,
  name: r.name,
  email: r.email,
  status: r.employment_status,
  positionTitle: r.position_title,
  departmentName: r.department_name,
  managerId: r.manager_id,
  depth: r.depth,
  children: [],
});

function buildForest(nodes: OrgNode[], rootIds?: Set<number>): OrgNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const roots: OrgNode[] = [];
  for (const n of nodes) {
    const parent = n.managerId !== null ? byId.get(n.managerId) : undefined;
    if (parent && !rootIds?.has(n.id)) parent.children.push(n);
    else roots.push(n);
  }
  return roots;
}

/** Only HR or the manager themself (or someone above them) may browse someone's subtree. */
async function assertCanSeeTeamOf(user: AuthUser, employeeId: number) {
  const view = await assertCanViewEmployee(pool, user, employeeId);
  if (user.role === Roles.EMPLOYEE && user.employeeId !== employeeId) throw new ForbiddenError();
  return view;
}

export async function directReports(user: AuthUser, managerId: number) {
  await assertCanSeeTeamOf(user, managerId);
  const { rows } = await pool.query(
    `SELECT ${NODE_COLUMNS} FROM employees e JOIN departments d ON d.id = e.department_id
      WHERE e.manager_id = $1 ORDER BY e.first_name, e.last_name`,
    [managerId],
  );
  return rows.map(toNode);
}

/** Full subtree (all descendants) as a nested tree, via one recursive CTE. */
export async function reportingTree(user: AuthUser, managerId: number) {
  await assertCanSeeTeamOf(user, managerId);
  const { rows } = await pool.query(
    `WITH RECURSIVE sub(id, depth) AS (
       SELECT $1::bigint, 0
       UNION ALL
       SELECT e.id, s.depth + 1 FROM employees e JOIN sub s ON e.manager_id = s.id WHERE s.depth < 1000
     )
     SELECT ${NODE_COLUMNS}, s.depth FROM sub s JOIN employees e ON e.id = s.id JOIN departments d ON d.id = e.department_id
     ORDER BY s.depth, e.first_name`,
    [managerId],
  );
  const nodes = rows.map(toNode);
  return buildForest(nodes, new Set([managerId]))[0];
}

/** Chain of managers from the employee up to the top (employee first). */
export async function reportingLine(user: AuthUser, employeeId: number) {
  await assertCanViewEmployee(pool, user, employeeId);
  const { rows } = await pool.query(
    `WITH RECURSIVE up(id, depth) AS (
       SELECT $1::bigint, 0
       UNION ALL
       SELECT e.manager_id, u.depth + 1 FROM employees e JOIN up u ON e.id = u.id
        WHERE e.manager_id IS NOT NULL AND u.depth < 1000
     )
     SELECT ${NODE_COLUMNS}, u.depth FROM up u JOIN employees e ON e.id = u.id JOIN departments d ON d.id = e.department_id
     ORDER BY u.depth`,
    [employeeId],
  );
  return rows.map(toNode);
}

/**
 * Role-scoped organization chart:
 *  HR       -> whole organization (active employees) as a forest
 *  Manager  -> their own subtree
 *  Employee -> their reporting line (chain of managers), as a single branch
 */
export async function orgChart(user: AuthUser, includeInactive = false) {
  if (user.role === Roles.HR_ADMIN) {
    const { rows } = await pool.query(
      `SELECT ${NODE_COLUMNS} FROM employees e JOIN departments d ON d.id = e.department_id
       ${includeInactive ? '' : "WHERE e.employment_status = 'ACTIVE'"} ORDER BY e.first_name, e.last_name`,
    );
    return buildForest(rows.map(toNode));
  }
  if (user.role === Roles.MANAGER) {
    return [await reportingTree(user, user.employeeId)];
  }
  const line = await reportingLine(user, user.employeeId);
  // Turn [self, manager, grand-manager...] into a single nested branch rooted at the top.
  let branch: OrgNode | null = null;
  for (const node of line) {
    node.children = branch ? [branch] : [];
    branch = node;
  }
  return branch ? [branch] : [];
}

