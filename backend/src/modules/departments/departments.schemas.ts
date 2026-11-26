import { z } from '../../common/openapi';

export const DepartmentSchema = z
  .object({
    id: z.number(),
    code: z.string(),
    name: z.string(),
    parentId: z.number().nullable(),
    isActive: z.boolean(),
    activeEmployeeCount: z.number(),
    version: z.number(),
  })
  .openapi('Department');

export type Department = z.infer<typeof DepartmentSchema>;
export type DepartmentNode = Department & { children: DepartmentNode[] };

export const CreateDepartmentSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/, '2-30 letters, digits, - or _'),
    name: z.string().trim().min(1).max(150),
    parentId: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .openapi('CreateDepartment');

export const UpdateDepartmentSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    parentId: z.number().int().positive().nullable().optional(),
    version: z.number().int().positive().optional(),
  })
  .strict()
  .openapi('UpdateDepartment');

export const ListDepartmentsQuery = z.object({
  includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
