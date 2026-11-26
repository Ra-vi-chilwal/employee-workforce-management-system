import { http } from './client';
import type {
  Assignment, Balance, Department, Employee, ImportJob, ImportRowResult, LeaveDetail, LeaveSummary, LeaveType, Me,
  OrgNode, Page, Position, Workflow, WorkflowStep,
} from '../types';

type Query = Record<string, string | number | boolean | undefined | null>;
const clean = (q: Query) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== ''));
const get = async <T>(url: string, params: Query = {}) => (await http.get<T>(url, { params: clean(params) })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body)).data;
const patch = async <T>(url: string, body?: unknown) => (await http.patch<T>(url, body)).data;
const put = async <T>(url: string, body?: unknown) => (await http.put<T>(url, body)).data;

export const authApi = {
  login: (email: string, password: string) => post<{ token: string; user: Me }>('/auth/login', { email, password }),
  me: () => get<Me>('/auth/me'),
};

export const employeesApi = {
  list: (q: Query) => get<Page<Employee>>('/employees', q),
  get: (id: number) => get<Employee>(`/employees/${id}`),
  me: () => get<Employee>('/employees/me'),
  updateMe: (body: Partial<Employee>) => patch<Employee>('/employees/me', body),
  create: (body: unknown) => post<Employee>('/employees', body),
  update: (id: number, body: unknown) => patch<Employee>(`/employees/${id}`, body),
  deactivate: (id: number) => post<{ employee: Employee; summary: Record<string, number | null> }>(`/employees/${id}/deactivate`),
  activate: (id: number) => post<Employee>(`/employees/${id}/activate`),
  positions: (id: number) => get<Assignment[]>(`/employees/${id}/positions`),
  audit: (id: number) => get<{ id: number; action: string; changes: Record<string, unknown>; actor: string | null; at: string }[]>(`/employees/${id}/audit`),
  directReports: (id: number) => get<OrgNode[]>(`/employees/${id}/direct-reports`),
  reportingTree: (id: number) => get<OrgNode>(`/employees/${id}/reporting-tree`),
  reportingLine: (id: number) => get<OrgNode[]>(`/employees/${id}/reporting-line`),
  setManager: (id: number, managerId: number | null) => put(`/employees/${id}/manager`, { managerId }),
};

export const orgApi = {
  chart: (includeInactive = false) => get<OrgNode[]>('/org/chart', { includeInactive }),
};

export const departmentsApi = {
  list: (includeInactive = false) => get<Department[]>('/departments', { includeInactive }),
  tree: (includeInactive = false) => get<Department[]>('/departments/tree', { includeInactive }),
  create: (body: { code: string; name: string; parentId?: number | null }) => post<Department>('/departments', body),
  update: (id: number, body: { name?: string; parentId?: number | null; version?: number }) => patch<Department>(`/departments/${id}`, body),
  deactivate: (id: number) => post<Department>(`/departments/${id}/deactivate`),
  activate: (id: number) => post<Department>(`/departments/${id}/activate`),
};

export const positionsApi = {
  list: (q: Query) => get<Page<Position>>('/positions', q),
  create: (body: unknown) => post<Position>('/positions', body),
  update: (id: number, body: unknown) => patch<Position>(`/positions/${id}`, body),
  history: (id: number) => get<Assignment[]>(`/positions/${id}/assignments`),
  assign: (id: number, employeeId: number, startDate: string) => post<Assignment>(`/positions/${id}/assignments`, { employeeId, startDate }),
  endAssignment: (assignmentId: number, endDate: string, reason?: string) => post<Assignment>(`/assignments/${assignmentId}/end`, { endDate, reason }),
};

export const leaveApi = {
  types: () => get<LeaveType[]>('/leave/types'),
  balances: (q: Query = {}) => get<{ employeeId: number; year: number; balances: Balance[] }>('/leave/balances', q),
  apply: (body: { leaveTypeId: number; startDate: string; endDate: string; reason: string }) => post<LeaveDetail>('/leave/requests', body),
  list: (q: Query) => get<Page<LeaveSummary>>('/leave/requests', q),
  get: (id: number) => get<LeaveDetail>(`/leave/requests/${id}`),
  approve: (id: number, stepOrder?: number, comment?: string) => post<LeaveDetail>(`/leave/requests/${id}/approve`, { stepOrder, comment: comment || undefined }),
  reject: (id: number, comment: string, stepOrder?: number) => post<LeaveDetail>(`/leave/requests/${id}/reject`, { stepOrder, comment }),
  cancel: (id: number) => post<LeaveDetail>(`/leave/requests/${id}/cancel`, {}),
  inbox: () => get<LeaveSummary[]>('/leave/approvals/inbox'),
};

export const workflowsApi = {
  active: (code = 'LEAVE') => get<Workflow>(`/workflows/${code}`),
  versions: (code = 'LEAVE') => get<Workflow[]>(`/workflows/${code}/versions`),
  save: (body: { name?: string; expectedVersion?: number; steps: WorkflowStep[] }, code = 'LEAVE') => put<Workflow>(`/workflows/${code}`, body),
};

export const importsApi = {
  list: (q: Query) => get<Page<ImportJob>>('/imports', q),
  get: (id: string) => get<ImportJob>(`/imports/${id}`),
  rows: (id: string, q: Query) => get<Page<ImportRowResult>>(`/imports/${id}/rows`, q),
  upload: async (file: File, onProgress?: (pct: number) => void) => {
    const form = new FormData();
    form.append('file', file);
    return (await http.post<ImportJob>('/imports', form, {
      onUploadProgress: (e) => e.total && onProgress?.(Math.round((e.loaded / e.total) * 100)),
    })).data;
  },
};
