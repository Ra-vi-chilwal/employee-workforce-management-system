import { z } from '../../common/openapi';
import { isoDate, optionalText, PaginationQuery } from '../../common/validation';

/**
 * Restricted personal fields: returned to HR and to the employee themself, but NEVER to a Manager
 * viewing a team member (they are stripped server-side, not hidden in the UI).
 */
export const RESTRICTED_FIELDS = ['homeAddress', 'dateOfBirth', 'personalEmail', 'emergencyContactName', 'emergencyContactPhone'] as const;

/** Fields an employee may change on their own record via PATCH /employees/me. Anything else -> 422. */
export const SELF_SERVICE_FIELDS = ['phone', 'homeAddress', 'personalEmail', 'emergencyContactName', 'emergencyContactPhone'] as const;

const ROLE = z.enum(['HR_ADMIN', 'MANAGER', 'EMPLOYEE']);
const phone = z.string().trim().regex(/^[+0-9()\-\s]{6,30}$/, 'Invalid phone number');

export const EmployeeSchema = z
  .object({
    id: z.number(),
    employeeCode: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    dateOfJoining: z.string(),
    employmentStatus: z.enum(['ACTIVE', 'INACTIVE']),
    department: z.object({ id: z.number(), code: z.string(), name: z.string() }),
    manager: z.object({ id: z.number(), employeeCode: z.string(), name: z.string() }).nullable(),
    position: z.object({ id: z.number(), code: z.string(), title: z.string() }).nullable(),
    role: ROLE.nullable(),
    homeAddress: z.string().nullable().optional(),
    dateOfBirth: z.string().nullable().optional(),
    personalEmail: z.string().nullable().optional(),
    emergencyContactName: z.string().nullable().optional(),
    emergencyContactPhone: z.string().nullable().optional(),
    deactivatedAt: z.string().nullable(),
    version: z.number(),
  })
  .openapi('Employee', { description: 'Restricted fields (homeAddress, dateOfBirth, personalEmail, emergencyContact*) are omitted for Managers.' });

const personalFields = {
  phone: phone.nullable().optional(),
  homeAddress: optionalText(500),
  dateOfBirth: isoDate.nullable().optional(),
  personalEmail: z.string().trim().toLowerCase().email().nullable().optional(),
  emergencyContactName: optionalText(150),
  emergencyContactPhone: phone.nullable().optional(),
};

export const CreateEmployeeSchema = z
  .object({
    employeeCode: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/, '2-30 letters, digits, - or _'),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email(),
    dateOfJoining: isoDate,
    departmentId: z.number().int().positive(),
    positionId: z.number().int().positive().nullable().optional(),
    managerId: z.number().int().positive().nullable().optional(),
    employmentStatus: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
    ...personalFields,
    account: z
      .object({ role: ROLE, password: z.string().min(8, 'Password must be at least 8 characters').max(100) })
      .strict()
      .optional()
      .openapi({ description: 'Optionally create a login for the employee' }),
  })
  .strict()
  .openapi('CreateEmployee');

export const UpdateEmployeeSchema = z
  .object({
    version: z.number().int().positive().openapi({ description: 'Optimistic lock: the version you loaded' }),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    email: z.string().trim().toLowerCase().email().optional(),
    dateOfJoining: isoDate.optional(),
    departmentId: z.number().int().positive().optional(),
    managerId: z.number().int().positive().nullable().optional(),
    positionId: z.number().int().positive().nullable().optional(),
    positionStartDate: isoDate.optional(),
    role: ROLE.optional(),
    ...personalFields,
  })
  .strict()
  .openapi('UpdateEmployee');

export const SelfUpdateSchema = z.object(personalFields).strict().openapi('SelfServiceUpdate');

export const SORTABLE = {
  employeeCode: 'e.employee_code',
  firstName: 'e.first_name',
  lastName: 'e.last_name',
  email: 'e.email',
  dateOfJoining: 'e.date_of_joining',
  department: 'd.name',
  status: 'e.employment_status',
} as const;

export const ListEmployeesQuery = PaginationQuery.extend({
  q: z.string().trim().max(100).optional().openapi({ description: 'Searches name, email and employee code' }),
  departmentId: z.coerce.number().int().positive().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  sortBy: z.enum(Object.keys(SORTABLE) as [keyof typeof SORTABLE, ...(keyof typeof SORTABLE)[]]).default('employeeCode'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
});
