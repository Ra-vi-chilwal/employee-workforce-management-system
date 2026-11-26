import { pool, withTransaction, type Db } from '../../db/pool';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../common/errors';

export interface WorkflowStepInput {
  name: string;
  approverType: 'REPORTING_MANAGER' | 'ROLE';
  approverRole?: string | null;
  minLeaveDays?: number | null;
}

async function loadWorkflow(db: Db, workflowId: number) {
  const { rows: [wf] } = await db.query(
    `SELECT w.*, e.first_name || ' ' || e.last_name AS created_by_name
       FROM approval_workflows w LEFT JOIN employees e ON e.id = w.created_by WHERE w.id = $1`,
    [workflowId],
  );
  if (!wf) throw new NotFoundError('Workflow');
  const { rows: steps } = await db.query(
    'SELECT * FROM approval_workflow_steps WHERE workflow_id = $1 ORDER BY step_order',
    [workflowId],
  );
  const { rows: [usage] } = await db.query(
    `SELECT count(*) FILTER (WHERE status = 'PENDING') AS in_flight, count(*) AS total FROM leave_requests WHERE workflow_id = $1`,
    [workflowId],
  );
  return {
    id: wf.id,
    code: wf.code,
    name: wf.name,
    version: wf.version,
    isActive: wf.is_active,
    createdBy: wf.created_by_name,
    createdAt: wf.created_at.toISOString(),
    inFlightRequests: usage.in_flight,
    totalRequests: usage.total,
    steps: steps.map((s) => ({
      stepOrder: s.step_order,
      name: s.name,
      approverType: s.approver_type,
      approverRole: s.approver_role,
      minLeaveDays: s.min_leave_days,
    })),
  };
}

export async function getActiveWorkflow(code: string) {
  const { rows: [wf] } = await pool.query('SELECT id FROM approval_workflows WHERE code = $1 AND is_active', [code]);
  if (!wf) throw new NotFoundError('Active workflow');
  return loadWorkflow(pool, wf.id);
}

export async function listVersions(code: string) {
  const { rows } = await pool.query('SELECT id FROM approval_workflows WHERE code = $1 ORDER BY version DESC', [code]);
  return Promise.all(rows.map((r) => loadWorkflow(pool, r.id)));
}

/**
 * Saving a configuration never edits steps in place: it creates version N+1 and makes it the active one.
 * Requests already in progress keep their own copied steps (leave_request_steps) and finish on the old
 * version; only new submissions pick up the new steps.
 *
 * expectedVersion gives optimistic concurrency between two HR admins editing at the same time.
 */
export async function saveWorkflow(
  code: string,
  input: { name?: string; expectedVersion?: number; steps: WorkflowStepInput[] },
  actorId: number,
) {
  const validRoles = new Set((await pool.query('SELECT code FROM roles')).rows.map((r) => r.code));
  input.steps.forEach((s, i) => {
    if (s.approverType === 'ROLE' && (!s.approverRole || !validRoles.has(s.approverRole))) {
      throw new BusinessRuleError(`Step ${i + 1}: a ROLE step needs a valid approverRole`, 'INVALID_WORKFLOW');
    }
    if (s.approverType === 'REPORTING_MANAGER' && s.approverRole) {
      throw new BusinessRuleError(`Step ${i + 1}: REPORTING_MANAGER steps must not set approverRole`, 'INVALID_WORKFLOW');
    }
  });

  const newId = await withTransaction(async (client) => {
    const { rows: [current] } = await client.query(
      'SELECT id, name, version FROM approval_workflows WHERE code = $1 AND is_active FOR UPDATE',
      [code],
    );
    if (input.expectedVersion !== undefined && current && current.version !== input.expectedVersion) {
      throw new ConflictError(
        `The workflow was changed by someone else (now version ${current.version}). Reload and retry.`,
        'STALE_VERSION',
      );
    }
    const { rows: [{ next }] } = await client.query(
      'SELECT COALESCE(max(version), 0) + 1 AS next FROM approval_workflows WHERE code = $1',
      [code],
    );
    if (current) await client.query('UPDATE approval_workflows SET is_active = false WHERE id = $1', [current.id]);

    const { rows: [wf] } = await client.query(
      `INSERT INTO approval_workflows (code, name, version, is_active, created_by) VALUES ($1, $2, $3, true, $4) RETURNING id`,
      [code, input.name ?? current?.name ?? `${code} approval`, next, actorId],
    );
    for (const [i, s] of input.steps.entries()) {
      await client.query(
        `INSERT INTO approval_workflow_steps (workflow_id, step_order, name, approver_type, approver_role, min_leave_days)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [wf.id, i + 1, s.name, s.approverType, s.approverType === 'ROLE' ? s.approverRole : null, s.minLeaveDays ?? null],
      );
    }
    return wf.id as number;
  });
  return loadWorkflow(pool, newId);
}
