/** True when err is a PostgreSQL error with the given SQLSTATE (and optionally constraint name). */
export function isPgError(err: unknown, code: string, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string } | null;
  return !!e && e.code === code && (constraint === undefined || e.constraint === constraint);
}

export const PG = {
  UNIQUE_VIOLATION: '23505',
  EXCLUSION_VIOLATION: '23P01',
  CHECK_VIOLATION: '23514',
  FK_VIOLATION: '23503',
} as const;

/** Advisory-lock keys used to serialize structural changes (see hierarchy & departments services). */
export const LOCKS = {
  REPORTING_HIERARCHY: 727_101,
  DEPARTMENT_TREE: 727_102,
  POSITION_TREE: 727_103,
} as const;
