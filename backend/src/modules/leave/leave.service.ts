import type { PoolClient } from 'pg';
import { pool, withTransaction, type Db } from '../../db/pool';
import {
  BusinessRuleError, ConflictError, ForbiddenError, NotFoundError,
} from '../../common/errors';
import { isPgError, PG } from '../../common/dbErrors';
import { assertCanViewEmployee, isInTeam, teamCte } from '../../common/access';
import { countWorkingDays } from '../../common/workingDays';
import { toPage } from '../../common/validation';
import { Roles, type AuthUser } from '../../common/roles';

/*
 * WORKFLOW MODEL
 * --------------
 * approval_workflows / approval_workflow_steps hold the CONFIGURATION (versioned; one active version).
 * On submission the active version's steps are COPIED into leave_request_steps - the request's own
 * workflow instance. Later configuration changes create a new version and never touch in-flight
 * requests, which finish on the steps they started with.
 *
 * Step statuses: WAITING -> PENDING -> APPROVED | REJECTED, or SKIPPED (condition not met / no manager),
 *                CANCELLED (request cancelled or rejected earlier).
 * leave_requests.current_step_order points at the single PENDING step while the request is PENDING.
 *
 * CONCURRENCY
 * -----------
 * Every action locks the leave_requests row (SELECT ... FOR UPDATE) and then re-validates status and
 * current step. Two approvers clicking at the same moment are serialized: the second sees the step
 * already acted on and gets 409. Balance changes lock the leave_balances row, and the table's CHECK
 * (used + pending <= allocated) plus the EXCLUDE constraint on overlapping dates are last-line guarantees.
 */

type StepRow = {
  id: number; step_order: number; name: string; approver_type: string; approver_role: string | null;
  assigned_employee_id: number | null; status: string;
};

// ---------------------------------------------------------------------------------------
// Leave types & balances
// ---------------------------------------------------------------------------------------

export async function listLeaveTypes() {
  const { rows } = await pool.query('SELECT id, code, name, annual_allocation FROM leave_types WHERE is_active ORDER BY id');
  return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, annualAllocation: r.annual_allocation }));
}

/** Balance rows are created lazily (from the type's annual allocation) the first time a year is touched. */
async function ensureBalances(db: Db, employeeId: number, year: number) {
  await db.query(
    `INSERT INTO leave_balances (employee_id, leave_type_id, year, allocated)
     SELECT $1, t.id, $2, t.annual_allocation FROM leave_types t WHERE t.is_active
     ON CONFLICT DO NOTHING`,
    [employeeId, year],
  );
}

export async function getBalances(user: AuthUser, employeeId: number | undefined, year: number | undefined) {
  const targetId = employeeId ?? user.employeeId;
  await assertCanViewEmployee(pool, user, targetId);
  const y = year ?? new Date().getUTCFullYear();
  await ensureBalances(pool, targetId, y);
  const { rows } = await pool.query(
    `SELECT t.id, t.code, t.name, b.allocated, b.used, b.pending
       FROM leave_balances b JOIN leave_types t ON t.id = b.leave_type_id
      WHERE b.employee_id = $1 AND b.year = $2 ORDER BY t.id`,
    [targetId, y],
  );
  return {
    employeeId: targetId,
    year: y,
    balances: rows.map((r) => ({
      leaveTypeId: r.id, code: r.code, name: r.name,
      allocated: r.allocated, used: r.used, pending: r.pending, available: r.allocated - r.used - r.pending,
    })),
  };
}

// ---------------------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------------------

export async function applyLeave(
  user: AuthUser,
  input: { leaveTypeId: number; startDate: string; endDate: string; reason: string },
) {
  const days = countWorkingDays(input.startDate, input.endDate);
  if (days === 0) throw new BusinessRuleError('The selected dates contain no working days', 'NO_WORKING_DAYS');
  const year = Number(input.startDate.slice(0, 4));

  try {
    const id = await withTransaction(async (client) => {
      const { rows: [type] } = await client.query('SELECT id, name FROM leave_types WHERE id = $1 AND is_active', [input.leaveTypeId]);
      if (!type) throw new BusinessRuleError('Unknown or inactive leave type', 'INVALID_LEAVE_TYPE');

      // 1. Balance: lock the row so concurrent submissions see each other's pending days.
      await ensureBalances(client, user.employeeId, year);
      const { rows: [bal] } = await client.query(
        `SELECT allocated, used, pending FROM leave_balances
          WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3 FOR UPDATE`,
        [user.employeeId, input.leaveTypeId, year],
      );
      const available = bal.allocated - bal.used - bal.pending;
      if (days > available) {
        throw new BusinessRuleError(
          `Insufficient ${type.name} balance: requested ${days} working day(s), available ${available} (pending requests are counted)`,
          'INSUFFICIENT_BALANCE',
          { requested: days, available, allocated: bal.allocated, used: bal.used, pending: bal.pending },
        );
      }

      // 2. Overlap with own pending/approved requests (friendly message; the EXCLUDE constraint is the guarantee).
      const { rows: overlap } = await client.query(
        `SELECT id, start_date, end_date, status FROM leave_requests
          WHERE employee_id = $1 AND status IN ('PENDING', 'APPROVED')
            AND daterange(start_date, end_date, '[]') && daterange($2::date, $3::date, '[]') LIMIT 1`,
        [user.employeeId, input.startDate, input.endDate],
      );
      if (overlap[0]) {
        const o = overlap[0];
        throw new ConflictError(
          `Overlaps your ${o.status.toLowerCase()} request #${o.id} (${o.start_date} to ${o.end_date})`,
          'LEAVE_OVERLAP',
          { requestId: o.id },
        );
      }

      // 3. Snapshot the active workflow into this request.
      const { rows: [wf] } = await client.query(`SELECT id FROM approval_workflows WHERE code = 'LEAVE' AND is_active`);
      if (!wf) throw new BusinessRuleError('No active leave approval workflow is configured', 'NO_ACTIVE_WORKFLOW');
      const { rows: configSteps } = await client.query(
        'SELECT step_order, name, approver_type, approver_role, min_leave_days FROM approval_workflow_steps WHERE workflow_id = $1 ORDER BY step_order',
        [wf.id],
      );

      const { rows: [requester] } = await client.query(
        `SELECT e.manager_id, m.employment_status AS manager_status
           FROM employees e LEFT JOIN employees m ON m.id = e.manager_id WHERE e.id = $1`,
        [user.employeeId],
      );
      const managerId: number | null = requester.manager_id && requester.manager_status === 'ACTIVE' ? requester.manager_id : null;

      const { rows: [req] } = await client.query(
        `INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, working_days, reason, status, workflow_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7) RETURNING id`,
        [user.employeeId, input.leaveTypeId, input.startDate, input.endDate, days, input.reason, wf.id],
      );

      const planned = planSteps(configSteps, days, managerId);
      for (const s of planned) {
        await client.query(
          `INSERT INTO leave_request_steps (leave_request_id, step_order, name, approver_type, approver_role, assigned_employee_id, status, comment)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [req.id, s.stepOrder, s.name, s.approverType, s.approverRole, s.assignedEmployeeId, s.status, s.note],
        );
      }

      await history(client, req.id, null, user.employeeId, 'SUBMITTED', null, 'PENDING', input.reason);
      for (const s of planned.filter((p) => p.status === 'SKIPPED')) {
        await history(client, req.id, s.stepOrder, null, 'SKIPPED', null, null, s.note);
      }

      const first = planned.find((p) => p.status === 'PENDING');
      if (first) {
        await client.query('UPDATE leave_requests SET current_step_order = $2 WHERE id = $1', [req.id, first.stepOrder]);
        await client.query(
          'UPDATE leave_balances SET pending = pending + $4, updated_at = now() WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3',
          [user.employeeId, input.leaveTypeId, year, days],
        );
      } else {
        // Every step was skipped by its condition -> auto-approved.
        await client.query(`UPDATE leave_requests SET status = 'APPROVED', decided_at = now() WHERE id = $1`, [req.id]);
        await client.query(
          'UPDATE leave_balances SET used = used + $4, updated_at = now() WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3',
          [user.employeeId, input.leaveTypeId, year, days],
        );
        await history(client, req.id, null, null, 'APPROVED', 'PENDING', 'APPROVED', 'No approval steps apply - approved automatically');
      }
      return req.id as number;
    });
    return getLeaveRequest(user, id);
  } catch (err) {
    if (isPgError(err, PG.EXCLUSION_VIOLATION, 'leave_requests_no_overlap')) {
      throw new ConflictError('Overlaps another of your pending or approved requests', 'LEAVE_OVERLAP');
    }
    if (isPgError(err, PG.CHECK_VIOLATION, 'leave_balances_not_exceeded')) {
      throw new BusinessRuleError('Insufficient leave balance', 'INSUFFICIENT_BALANCE');
    }
    throw err;
  }
}

interface PlannedStep {
  stepOrder: number; name: string; approverType: string; approverRole: string | null;
  assignedEmployeeId: number | null; status: 'PENDING' | 'WAITING' | 'SKIPPED'; note: string | null;
}

/**
 * Turns the configured steps into this request's concrete steps.
 *  - min_leave_days: step only applies when the request is at least that many working days (else SKIPPED).
 *  - REPORTING_MANAGER: assigned to the requester's direct, active manager.
 *    No manager -> SKIPPED if a later step still applies (someone still approves), otherwise
 *    routed to HR (approver_role = HR_ADMIN) so the request is never approved without review.
 */
export function planSteps(
  config: { step_order: number; name: string; approver_type: string; approver_role: string | null; min_leave_days: number | null }[],
  days: number,
  managerId: number | null,
): PlannedStep[] {
  const steps: PlannedStep[] = config.map((c) => ({
    stepOrder: c.step_order, name: c.name, approverType: c.approver_type, approverRole: c.approver_role,
    assignedEmployeeId: null, status: 'WAITING', note: null,
  }));

  config.forEach((c, i) => {
    if (c.min_leave_days && days < c.min_leave_days) {
      steps[i].status = 'SKIPPED';
      steps[i].note = `Only required for ${c.min_leave_days}+ working days`;
    }
  });

  steps.forEach((s, i) => {
    if (s.status === 'SKIPPED' || s.approverType !== 'REPORTING_MANAGER') return;
    if (managerId) {
      s.assignedEmployeeId = managerId;
      return;
    }
    const laterApplies = steps.slice(i + 1).some((x) => x.status !== 'SKIPPED');
    if (laterApplies) {
      s.status = 'SKIPPED';
      s.note = 'Requester has no active manager';
    } else {
      s.approverType = 'ROLE';
      s.approverRole = Roles.HR_ADMIN;
      s.note = 'Requester has no active manager - routed to HR';
    }
  });

  const first = steps.find((s) => s.status === 'WAITING');
  if (first) first.status = 'PENDING';
  return steps;
}

// ---------------------------------------------------------------------------------------
// Approve / reject / cancel
// ---------------------------------------------------------------------------------------

function canActOnStep(user: AuthUser, step: StepRow): boolean {
  if (step.approver_type === 'REPORTING_MANAGER') return step.assigned_employee_id === user.employeeId;
  return step.approver_role === user.role;
}

export async function actOnLeave(
  user: AuthUser,
  requestId: number,
  action: 'APPROVE' | 'REJECT',
  input: { comment?: string; stepOrder?: number },
) {
  await withTransaction(async (client) => {
    // Lock the request: all actions on one request are serialized from here on.
    const { rows: [req] } = await client.query('SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE', [requestId]);
    if (!req) throw new NotFoundError('Leave request');
    if (req.employee_id === user.employeeId) {
      throw new ForbiddenError('You cannot approve or reject your own leave request', 'SELF_APPROVAL_NOT_ALLOWED');
    }
    if (req.status !== 'PENDING') {
      throw new ConflictError(`Request is already ${req.status.toLowerCase()}`, 'INVALID_STATUS_TRANSITION');
    }
    if (input.stepOrder !== undefined && input.stepOrder !== req.current_step_order) {
      throw new ConflictError('This approval step has already been acted on', 'STEP_ALREADY_ACTED');
    }

    const { rows: [step] } = await client.query<StepRow>(
      `SELECT * FROM leave_request_steps WHERE leave_request_id = $1 AND step_order = $2`,
      [requestId, req.current_step_order],
    );
    if (!step || step.status !== 'PENDING') throw new ConflictError('No pending step to act on', 'STEP_ALREADY_ACTED');
    if (!canActOnStep(user, step)) {
      throw new ForbiddenError('You are not the approver for the current step of this request', 'NOT_CURRENT_APPROVER');
    }

    const year = Number(req.start_date.slice(0, 4));
    const stepStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await client.query(
      `UPDATE leave_request_steps SET status = $2, acted_by = $3, acted_at = now(), comment = $4 WHERE id = $1`,
      [step.id, stepStatus, user.employeeId, input.comment ?? null],
    );

    if (action === 'REJECT') {
      await client.query(
        `UPDATE leave_request_steps SET status = 'CANCELLED' WHERE leave_request_id = $1 AND status = 'WAITING'`,
        [requestId],
      );
      await finalize(client, req, 'REJECTED', year);
      await history(client, requestId, step.step_order, user.employeeId, 'REJECTED', 'PENDING', 'REJECTED', input.comment ?? null);
      return;
    }

    const { rows: [next] } = await client.query(
      `SELECT step_order FROM leave_request_steps WHERE leave_request_id = $1 AND status = 'WAITING'
       ORDER BY step_order LIMIT 1`,
      [requestId],
    );
    if (next) {
      await client.query(`UPDATE leave_request_steps SET status = 'PENDING' WHERE leave_request_id = $1 AND step_order = $2`, [requestId, next.step_order]);
      await client.query(
        'UPDATE leave_requests SET current_step_order = $2, version = version + 1, updated_at = now() WHERE id = $1',
        [requestId, next.step_order],
      );
      await history(client, requestId, step.step_order, user.employeeId, 'APPROVED', 'PENDING', 'PENDING', input.comment ?? null);
    } else {
      await finalize(client, req, 'APPROVED', year);
      await history(client, requestId, step.step_order, user.employeeId, 'APPROVED', 'PENDING', 'APPROVED', input.comment ?? null);
    }
  });
  return getLeaveRequest(user, requestId, { skipAccessCheck: true });
}

/** Moves a PENDING request to a final status and settles the balance. */
async function finalize(client: PoolClient, req: any, status: 'APPROVED' | 'REJECTED' | 'CANCELLED', year: number) {
  await client.query(
    `UPDATE leave_requests SET status = $2, current_step_order = NULL, decided_at = now(), version = version + 1, updated_at = now()
      WHERE id = $1`,
    [req.id, status],
  );
  // pending -> used on approval; pending released on rejection/cancellation.
  await client.query(
    `UPDATE leave_balances
        SET pending = pending - $4,
            used = used + CASE WHEN $5 THEN $4 ELSE 0 END,
            updated_at = now()
      WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
    [req.employee_id, req.leave_type_id, year, req.working_days, status === 'APPROVED'],
  );
}

export async function cancelLeave(user: AuthUser, requestId: number, reason?: string) {
  await withTransaction(async (client) => {
    const { rows: [req] } = await client.query('SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE', [requestId]);
    if (!req) throw new NotFoundError('Leave request');
    if (req.employee_id !== user.employeeId) throw new ForbiddenError('You can only cancel your own requests', 'NOT_OWNER');
    if (req.status !== 'PENDING') throw new ConflictError(`Only pending requests can be cancelled (this one is ${req.status.toLowerCase()})`, 'INVALID_STATUS_TRANSITION');
    await client.query(
      `UPDATE leave_request_steps SET status = 'CANCELLED' WHERE leave_request_id = $1 AND status IN ('PENDING', 'WAITING')`,
      [requestId],
    );
    await finalize(client, req, 'CANCELLED', Number(req.start_date.slice(0, 4)));
    await history(client, requestId, null, user.employeeId, 'CANCELLED', 'PENDING', 'CANCELLED', reason ?? null);
  });
  return getLeaveRequest(user, requestId);
}

// ---------------------------------------------------------------------------------------
// Hooks used by employee deactivation
// ---------------------------------------------------------------------------------------

/**
 * A deactivated employee can no longer approve. Their open (PENDING/WAITING) manager steps move to
 * `replacementManagerId` (their own manager) or, if there is none / it would be the requester, to HR.
 */
export async function reassignApprovalsOf(client: PoolClient, deactivatedId: number, replacementManagerId: number | null, actorId: number | null) {
  const { rows } = await client.query(
    `SELECT s.id, s.step_order, s.leave_request_id, r.employee_id AS requester_id
       FROM leave_request_steps s JOIN leave_requests r ON r.id = s.leave_request_id
      WHERE s.assigned_employee_id = $1 AND s.status IN ('PENDING', 'WAITING') AND r.status = 'PENDING'
      FOR UPDATE OF r`,
    [deactivatedId],
  );
  for (const s of rows) {
    const toManager = replacementManagerId !== null && replacementManagerId !== s.requester_id;
    if (toManager) {
      await client.query('UPDATE leave_request_steps SET assigned_employee_id = $2 WHERE id = $1', [s.id, replacementManagerId]);
    } else {
      await client.query(
        `UPDATE leave_request_steps SET approver_type = 'ROLE', approver_role = 'HR_ADMIN', assigned_employee_id = NULL WHERE id = $1`,
        [s.id],
      );
    }
    await history(client, s.leave_request_id, s.step_order, actorId, 'REASSIGNED', null, null,
      toManager ? `Approver deactivated - reassigned to their manager (#${replacementManagerId})` : 'Approver deactivated - reassigned to HR');
  }
  return rows.length;
}

/** A deactivated employee's own pending requests are cancelled and their pending days released. */
export async function cancelPendingRequestsOf(client: PoolClient, employeeId: number, actorId: number | null) {
  const { rows } = await client.query(
    `SELECT * FROM leave_requests WHERE employee_id = $1 AND status = 'PENDING' FOR UPDATE`,
    [employeeId],
  );
  for (const req of rows) {
    await client.query(
      `UPDATE leave_request_steps SET status = 'CANCELLED' WHERE leave_request_id = $1 AND status IN ('PENDING', 'WAITING')`,
      [req.id],
    );
    await finalize(client, req, 'CANCELLED', Number(req.start_date.slice(0, 4)));
    await history(client, req.id, null, actorId, 'CANCELLED', 'PENDING', 'CANCELLED', 'Employee deactivated');
  }
  return rows.length;
}

// ---------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------

async function history(
  db: Db, requestId: number, stepOrder: number | null, actorId: number | null,
  action: string, from: string | null, to: string | null, comment: string | null,
) {
  await db.query(
    `INSERT INTO approval_history (leave_request_id, step_order, actor_id, action, from_status, to_status, comment)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [requestId, stepOrder, actorId, action, from, to, comment],
  );
}

const REQUEST_SELECT = `
  SELECT r.*, t.code AS type_code, t.name AS type_name,
         e.employee_code, e.first_name || ' ' || e.last_name AS employee_name,
         cs.name AS current_step_name, cs.approver_type AS current_approver_type,
         cs.approver_role AS current_approver_role, cs.assigned_employee_id AS current_assignee_id,
         ca.first_name || ' ' || ca.last_name AS current_assignee_name
    FROM leave_requests r
    JOIN leave_types t ON t.id = r.leave_type_id
    JOIN employees e ON e.id = r.employee_id
    LEFT JOIN leave_request_steps cs ON cs.leave_request_id = r.id AND cs.step_order = r.current_step_order
    LEFT JOIN employees ca ON ca.id = cs.assigned_employee_id`;

const toSummary = (r: any) => ({
  id: r.id,
  employee: { id: r.employee_id, employeeCode: r.employee_code, name: r.employee_name },
  leaveType: { id: r.leave_type_id, code: r.type_code, name: r.type_name },
  startDate: r.start_date,
  endDate: r.end_date,
  workingDays: r.working_days,
  reason: r.reason,
  status: r.status,
  currentStep: r.current_step_order === null ? null : {
    stepOrder: r.current_step_order,
    name: r.current_step_name,
    approver: r.current_approver_type === 'REPORTING_MANAGER'
      ? r.current_assignee_name
      : `Any ${String(r.current_approver_role).replace('_', ' ')}`,
  },
  version: r.version,
  createdAt: r.created_at.toISOString(),
  decidedAt: r.decided_at ? r.decided_at.toISOString() : null,
});

/** Who may see a request: requester, HR, requester's manager chain (Manager role), or anyone who is/was an approver on it. */
async function assertCanViewRequest(user: AuthUser, req: any) {
  if (user.role === Roles.HR_ADMIN || req.employee_id === user.employeeId) return;
  if (user.role === Roles.MANAGER && (await isInTeam(pool, user.employeeId, req.employee_id))) return;
  const { rows } = await pool.query(
    'SELECT 1 FROM leave_request_steps WHERE leave_request_id = $1 AND (assigned_employee_id = $2 OR acted_by = $2) LIMIT 1',
    [req.id, user.employeeId],
  );
  if (rows.length) return;
  throw new ForbiddenError('You do not have access to this leave request', 'OUT_OF_SCOPE');
}

export async function getLeaveRequest(user: AuthUser, id: number, opts: { skipAccessCheck?: boolean } = {}) {
  const { rows: [req] } = await pool.query(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  if (!req) throw new NotFoundError('Leave request');
  if (!opts.skipAccessCheck) await assertCanViewRequest(user, req);

  const [{ rows: steps }, { rows: hist }] = await Promise.all([
    pool.query(
      `SELECT s.*, a.first_name || ' ' || a.last_name AS assignee_name, b.first_name || ' ' || b.last_name AS actor_name
         FROM leave_request_steps s
         LEFT JOIN employees a ON a.id = s.assigned_employee_id
         LEFT JOIN employees b ON b.id = s.acted_by
        WHERE s.leave_request_id = $1 ORDER BY s.step_order`,
      [id],
    ),
    pool.query(
      `SELECT h.*, a.first_name || ' ' || a.last_name AS actor_name
         FROM approval_history h LEFT JOIN employees a ON a.id = h.actor_id
        WHERE h.leave_request_id = $1 ORDER BY h.created_at, h.id`,
      [id],
    ),
  ]);

  const currentStep = steps.find((s) => s.status === 'PENDING');
  return {
    ...toSummary(req),
    canAct: !!currentStep && req.employee_id !== user.employeeId && canActOnStep(user, currentStep),
    canCancel: req.status === 'PENDING' && req.employee_id === user.employeeId,
    steps: steps.map((s) => ({
      stepOrder: s.step_order,
      name: s.name,
      approverType: s.approver_type,
      approverRole: s.approver_role,
      assignee: s.assigned_employee_id ? { id: s.assigned_employee_id, name: s.assignee_name } : null,
      status: s.status,
      actedBy: s.acted_by ? { id: s.acted_by, name: s.actor_name } : null,
      actedAt: s.acted_at ? s.acted_at.toISOString() : null,
      comment: s.comment,
    })),
    history: hist.map((h) => ({
      id: h.id,
      stepOrder: h.step_order,
      action: h.action,
      actor: h.actor_id ? { id: h.actor_id, name: h.actor_name } : null,
      fromStatus: h.from_status,
      toStatus: h.to_status,
      comment: h.comment,
      at: h.created_at.toISOString(),
    })),
  };
}

export async function listLeaveRequests(
  user: AuthUser,
  q: { scope: 'mine' | 'team' | 'assigned' | 'all'; status?: string; employeeId?: number; page: number; pageSize: number },
) {
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const where: string[] = [];
  let cte = '';

  switch (q.scope) {
    case 'mine':
      where.push(`r.employee_id = ${p(user.employeeId)}`);
      break;
    case 'assigned': {
      // Requests where I am/was an approver, plus pending role-based steps I'm eligible for.
      const me = p(user.employeeId);
      const role = p(user.role);
      where.push(`r.employee_id <> ${me} AND EXISTS (
        SELECT 1 FROM leave_request_steps s WHERE s.leave_request_id = r.id
           AND (s.assigned_employee_id = ${me} OR s.acted_by = ${me}
                OR (s.status = 'PENDING' AND s.approver_type = 'ROLE' AND s.approver_role = ${role})))`);
      break;
    }
    case 'team':
      if (user.role === Roles.HR_ADMIN) break; // HR's "team" is everyone
      if (user.role !== Roles.MANAGER) throw new ForbiddenError('Only managers can view team leave');
      cte = `WITH RECURSIVE ${teamCte(p(user.employeeId))}`;
      where.push('r.employee_id IN (SELECT id FROM team)');
      break;
    case 'all':
      if (user.role !== Roles.HR_ADMIN) throw new ForbiddenError('Only HR can view all leave requests');
      break;
  }
  if (q.status) where.push(`r.status = ${p(q.status)}`);
  if (q.employeeId) where.push(`r.employee_id = ${p(q.employeeId)}`);

  const limit = p(q.pageSize);
  const offset = p((q.page - 1) * q.pageSize);
  const { rows } = await pool.query(
    `${cte} SELECT x.*, count(*) OVER() AS total FROM (${REQUEST_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}) x
     ORDER BY x.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return toPage(rows.map(toSummary), rows[0]?.total ?? 0, q.page, q.pageSize);
}

/** Pending steps the current user can act on right now. */
export async function approvalInbox(user: AuthUser) {
  const { rows } = await pool.query(
    `${REQUEST_SELECT}
      WHERE r.status = 'PENDING' AND r.employee_id <> $1
        AND cs.status = 'PENDING'
        AND ((cs.approver_type = 'REPORTING_MANAGER' AND cs.assigned_employee_id = $1)
          OR (cs.approver_type = 'ROLE' AND cs.approver_role = $2))
      ORDER BY r.created_at`,
    [user.employeeId, user.role],
  );
  return rows.map(toSummary);
}
