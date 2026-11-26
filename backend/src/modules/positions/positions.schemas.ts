import { z } from '../../common/openapi';
import { isoDate, PaginationQuery } from '../../common/validation';

const Ref = z.object({ id: z.number(), code: z.string(), name: z.string() });

export const PositionSchema = z
  .object({
    id: z.number(),
    code: z.string(),
    title: z.string(),
    department: Ref,
    reportsToPositionId: z.number().nullable(),
    isActive: z.boolean(),
    isVacant: z.boolean(),
    holder: z.object({ id: z.number(), employeeCode: z.string(), name: z.string(), since: z.string() }).nullable(),
    version: z.number(),
  })
  .openapi('Position');

export const AssignmentSchema = z
  .object({
    id: z.number(),
    employee: z.object({ id: z.number(), employeeCode: z.string(), name: z.string() }),
    position: z.object({ id: z.number(), code: z.string(), title: z.string() }),
    startDate: z.string(),
    endDate: z.string().nullable(),
    isActive: z.boolean(),
    endReason: z.string().nullable(),
    assignedBy: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi('PositionAssignment');

export const ListPositionsQuery = PaginationQuery.extend({
  q: z.string().trim().max(100).optional(),
  departmentId: z.coerce.number().int().positive().optional(),
  vacant: z.enum(['true', 'false']).optional(),
  includeInactive: z.enum(['true', 'false']).default('false'),
});

export const CreatePositionSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/, '2-30 letters, digits, - or _'),
    title: z.string().trim().min(1).max(150),
    departmentId: z.number().int().positive(),
    reportsToPositionId: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .openapi('CreatePosition');

export const UpdatePositionSchema = z
  .object({
    title: z.string().trim().min(1).max(150).optional(),
    departmentId: z.number().int().positive().optional(),
    reportsToPositionId: z.number().int().positive().nullable().optional(),
    isActive: z.boolean().optional(),
    version: z.number().int().positive().optional(),
  })
  .strict()
  .openapi('UpdatePosition');

export const AssignPositionSchema = z
  .object({
    employeeId: z.number().int().positive(),
    startDate: isoDate,
  })
  .strict()
  .openapi('AssignPosition');

export const EndAssignmentSchema = z
  .object({
    endDate: isoDate,
    reason: z.string().trim().max(200).optional(),
  })
  .strict()
  .openapi('EndAssignment');
