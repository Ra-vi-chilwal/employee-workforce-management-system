import { z } from '../../common/openapi';
import { isoDate, PaginationQuery } from '../../common/validation';

export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;

export const ApplyLeaveSchema = z
  .object({
    leaveTypeId: z.number().int().positive(),
    startDate: isoDate,
    endDate: isoDate,
    reason: z.string().trim().min(3, 'Please give a reason').max(1000),
  })
  .strict()
  .refine((v) => v.endDate >= v.startDate, { message: 'End date must be on or after start date', path: ['endDate'] })
  .refine((v) => v.startDate.slice(0, 4) === v.endDate.slice(0, 4), {
    message: 'A leave request cannot span two calendar years; split it into two requests',
    path: ['endDate'],
  })
  .openapi('ApplyLeave');

/** stepOrder (optional) = the step the client saw; protects against acting on a step that has moved on. */
export const ApproveSchema = z
  .object({
    comment: z.string().trim().max(1000).optional(),
    stepOrder: z.number().int().positive().optional(),
  })
  .strict()
  .openapi('ApproveLeave');

export const RejectSchema = z
  .object({
    comment: z.string().trim().min(1, 'A comment is required when rejecting').max(1000),
    stepOrder: z.number().int().positive().optional(),
  })
  .strict()
  .openapi('RejectLeave');

export const ListLeaveQuery = PaginationQuery.extend({
  scope: z.enum(['mine', 'team', 'assigned', 'all']).default('mine'),
  status: z.enum(LEAVE_STATUSES).optional(),
  employeeId: z.coerce.number().int().positive().optional(),
});

export const BalanceQuery = z.object({
  employeeId: z.coerce.number().int().positive().optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
