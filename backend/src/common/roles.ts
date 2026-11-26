export const Roles = {
  HR_ADMIN: 'HR_ADMIN',
  MANAGER: 'MANAGER',
  EMPLOYEE: 'EMPLOYEE',
} as const;

export type Role = (typeof Roles)[keyof typeof Roles];

export const ALL_ROLES: Role[] = [Roles.HR_ADMIN, Roles.MANAGER, Roles.EMPLOYEE];

/** The authenticated principal attached to each request by the auth middleware. */
export interface AuthUser {
  userId: number;
  employeeId: number;
  role: Role;
  email: string;
}
