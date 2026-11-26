import type { Db } from '../db/pool';

export type AuditAction =
  | 'CREATED' | 'UPDATED' | 'SELF_UPDATED' | 'DEACTIVATED' | 'ACTIVATED'
  | 'MANAGER_CHANGED' | 'POSITION_ASSIGNED' | 'POSITION_ENDED' | 'ROLE_CHANGED' | 'IMPORTED';

/** Appends a row to the employee audit trail (same transaction as the change). */
export async function writeEmployeeAudit(
  db: Db,
  employeeId: number,
  actorId: number | null,
  action: AuditAction,
  changes: Record<string, unknown> = {},
) {
  await db.query(
    'INSERT INTO employee_audit_log (employee_id, actor_id, action, changes) VALUES ($1, $2, $3, $4)',
    [employeeId, actorId, action, JSON.stringify(changes)],
  );
}

/** Field-level diff { field: { from, to } } for the audit trail. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(after)) {
    if (v !== undefined && before[k] !== v) out[k] = { from: before[k] ?? null, to: v };
  }
  return out;
}
