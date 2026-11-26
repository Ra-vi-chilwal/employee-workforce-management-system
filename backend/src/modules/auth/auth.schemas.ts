import { z } from '../../common/openapi';

export const LoginRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().openapi({ example: 'hr.admin@ewms.local' }),
    password: z.string().min(1).openapi({ example: 'Password@123' }),
  })
  .openapi('LoginRequest');

export const MeSchema = z
  .object({
    userId: z.number(),
    employeeId: z.number(),
    employeeCode: z.string(),
    role: z.enum(['HR_ADMIN', 'MANAGER', 'EMPLOYEE']),
    email: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    departmentId: z.number(),
    managerId: z.number().nullable(),
  })
  .openapi('Me');

export const LoginResponseSchema = z
  .object({ token: z.string(), expiresIn: z.string(), user: MeSchema })
  .openapi('LoginResponse');

export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type Me = z.infer<typeof MeSchema>;
