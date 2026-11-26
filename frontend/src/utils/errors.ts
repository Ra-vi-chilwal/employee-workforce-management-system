import type { FormInstance } from 'antd';
import { ApiError } from '../api/client';

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Unexpected error';
}

/**
 * Maps backend validation details ([{ path, message }]) onto antd form fields so server-side
 * validation errors show next to the right input. Returns true if any field error was applied.
 */
export function applyFieldErrors(form: FormInstance, err: unknown): boolean {
  if (!(err instanceof ApiError) || !Array.isArray(err.details)) return false;
  const fields = (err.details as { path?: string; message?: string }[])
    .filter((d) => d.path && form.getFieldInstance(d.path.split('.')) !== undefined) // only fields this form renders
    .map((d) => ({ name: d.path!.split('.'), errors: [d.message ?? 'Invalid value'] }));
  if (fields.length) form.setFields(fields as any);
  return fields.length > 0;
}

export const statusColor: Record<string, string> = {
  PENDING: 'gold',
  APPROVED: 'green',
  REJECTED: 'red',
  CANCELLED: 'default',
  ACTIVE: 'green',
  INACTIVE: 'default',
  QUEUED: 'default',
  PROCESSING: 'blue',
  COMPLETED: 'green',
  COMPLETED_WITH_ERRORS: 'orange',
  FAILED: 'red',
  SKIPPED: 'default',
  WAITING: 'default',
};

export const roleLabel: Record<string, string> = { HR_ADMIN: 'HR Administrator', MANAGER: 'Manager', EMPLOYEE: 'Employee' };
