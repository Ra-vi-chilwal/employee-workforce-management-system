import { z } from 'zod';
import { isValidIsoDate } from '../../common/validation';

/** File layout (CSV header row / first row of the first Excel sheet). Header names are case-insensitive. */
export const IMPORT_COLUMNS = [
  'employee_id',
  'first_name',
  'last_name',
  'email',
  'date_of_joining',
  'department_code',
  'position_code',
  'manager_employee_id',
  'employment_status',
] as const;

export const REQUIRED_COLUMNS = IMPORT_COLUMNS.filter((c) => !['position_code', 'manager_employee_id'].includes(c));

export type RawRow = Record<string, string>;

export interface ImportRow {
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  dateOfJoining: string;
  departmentCode: string;
  positionCode: string | null;
  managerEmployeeId: string | null;
  employmentStatus: 'ACTIVE' | 'INACTIVE';
}

export class ImportFileError extends Error {}

export const normalizeHeader = (h: string) => String(h ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

export function assertHeaders(headers: string[]) {
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length) {
    throw new ImportFileError(`Missing required column(s): ${missing.join(', ')}. Expected header: ${IMPORT_COLUMNS.join(',')}`);
  }
}

const emailSchema = z.string().email();

/**
 * Accepts the ISO format plus the day-first formats spreadsheet apps write back when a CSV is
 * opened and re-saved (Excel shows/saves dates in the OS regional format, e.g. 06-01-2025 or 6/1/2025).
 * Day-first is assumed for non-ISO input. Returns a normalized 'YYYY-MM-DD' string, or null if the
 * value is not a real calendar date in one of those formats.
 */
export function normalizeImportDate(value: string): string | null {
  const v = value.trim();
  const pad = (n: string) => n.padStart(2, '0');
  let iso: string | null = null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(v);
  if (m) iso = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v))) iso = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return iso && isValidIsoDate(iso) ? iso : null;
}

/** Pure, per-row format validation. Collects ALL problems so the failed-row report is useful. */
export function validateRow(raw: RawRow): { value: ImportRow | null; errors: string[] } {
  const get = (k: string) => String(raw[k] ?? '').trim();
  const errors: string[] = [];

  const employeeId = get('employee_id');
  if (!employeeId) errors.push('employee_id is required');
  else if (!/^[A-Za-z0-9_-]{2,30}$/.test(employeeId)) errors.push('employee_id must be 2-30 letters, digits, - or _');

  const firstName = get('first_name');
  const lastName = get('last_name');
  if (!firstName) errors.push('first_name is required');
  else if (firstName.length > 100) errors.push('first_name is too long (max 100)');
  if (!lastName) errors.push('last_name is required');
  else if (lastName.length > 100) errors.push('last_name is too long (max 100)');

  const email = get('email').toLowerCase();
  if (!email) errors.push('email is required');
  else if (!emailSchema.safeParse(email).success || email.length > 254) errors.push(`email '${email}' is not a valid email address`);

  const rawDate = get('date_of_joining');
  const dateOfJoining = rawDate ? normalizeImportDate(rawDate) : null;
  if (!rawDate) errors.push('date_of_joining is required');
  else if (!dateOfJoining) {
    errors.push(`date_of_joining '${rawDate}' is not a valid date - use YYYY-MM-DD (e.g. 2025-01-06) or DD-MM-YYYY (e.g. 06-01-2025)`);
  }

  const departmentCode = get('department_code');
  if (!departmentCode) errors.push('department_code is required');

  const status = get('employment_status').toUpperCase();
  if (!status) errors.push('employment_status is required');
  else if (status !== 'ACTIVE' && status !== 'INACTIVE') errors.push(`employment_status '${status}' must be ACTIVE or INACTIVE`);

  const positionCode = get('position_code') || null;
  if (positionCode && status === 'INACTIVE') errors.push('an INACTIVE employee cannot be assigned a position');

  const managerEmployeeId = get('manager_employee_id') || null;
  if (managerEmployeeId && employeeId && managerEmployeeId.toUpperCase() === employeeId.toUpperCase()) {
    errors.push('an employee cannot be their own manager');
  }

  if (errors.length) return { value: null, errors };
  return {
    value: {
      employeeId, firstName, lastName, email, dateOfJoining: dateOfJoining!, departmentCode, positionCode, managerEmployeeId,
      employmentStatus: status as 'ACTIVE' | 'INACTIVE',
    },
    errors,
  };
}

export const TEMPLATE_CSV =
  `${IMPORT_COLUMNS.join(',')}\n` +
  'EMP10001,Asha,Menon,asha.menon@example.com,2025-01-06,ENG-PLT,PLT-SWE-4,EMP00004,ACTIVE\n' +
  'EMP10002,Karan,Joshi,karan.joshi@example.com,2025-02-03,ENG-APP,,EMP10001,ACTIVE\n';
