export type Role = 'HR_ADMIN' | 'MANAGER' | 'EMPLOYEE';

export interface Me {
  userId: number;
  employeeId: number;
  employeeCode: string;
  role: Role;
  email: string;
  firstName: string;
  lastName: string;
  departmentId: number;
  managerId: number | null;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface Ref { id: number; code: string; name: string }

export interface Employee {
  id: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  dateOfJoining: string;
  employmentStatus: 'ACTIVE' | 'INACTIVE';
  department: Ref;
  manager: { id: number; employeeCode: string; name: string } | null;
  position: { id: number; code: string; title: string } | null;
  role: Role | null;
  homeAddress?: string | null;
  dateOfBirth?: string | null;
  personalEmail?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  deactivatedAt: string | null;
  version: number;
}

export interface Department {
  id: number;
  code: string;
  name: string;
  parentId: number | null;
  isActive: boolean;
  activeEmployeeCount: number;
  version: number;
  children?: Department[];
}

export interface Position {
  id: number;
  code: string;
  title: string;
  department: Ref;
  reportsToPositionId: number | null;
  isActive: boolean;
  isVacant: boolean;
  holder: { id: number; employeeCode: string; name: string; since: string } | null;
  version: number;
}

export interface Assignment {
  id: number;
  employee: { id: number; employeeCode: string; name: string };
  position: { id: number; code: string; title: string };
  startDate: string;
  endDate: string | null;
  isActive: boolean;
  endReason: string | null;
  assignedBy: string | null;
  createdAt: string;
}

export interface OrgNode {
  id: number;
  employeeCode: string;
  name: string;
  email: string;
  status: string;
  positionTitle: string | null;
  departmentName: string;
  managerId: number | null;
  children: OrgNode[];
}

export interface LeaveType { id: number; code: string; name: string; annualAllocation: number }

export interface Balance {
  leaveTypeId: number; code: string; name: string;
  allocated: number; used: number; pending: number; available: number;
}

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface LeaveSummary {
  id: number;
  employee: { id: number; employeeCode: string; name: string };
  leaveType: { id: number; code: string; name: string };
  startDate: string;
  endDate: string;
  workingDays: number;
  reason: string;
  status: LeaveStatus;
  currentStep: { stepOrder: number; name: string; approver: string } | null;
  version: number;
  createdAt: string;
  decidedAt: string | null;
}

export interface LeaveDetail extends LeaveSummary {
  canAct: boolean;
  canCancel: boolean;
  steps: {
    stepOrder: number; name: string; approverType: string; approverRole: string | null;
    assignee: { id: number; name: string } | null; status: string;
    actedBy: { id: number; name: string } | null; actedAt: string | null; comment: string | null;
  }[];
  history: {
    id: number; stepOrder: number | null; action: string; actor: { id: number; name: string } | null;
    fromStatus: string | null; toStatus: string | null; comment: string | null; at: string;
  }[];
}

export interface WorkflowStep {
  stepOrder?: number;
  name: string;
  approverType: 'REPORTING_MANAGER' | 'ROLE';
  approverRole?: Role | null;
  minLeaveDays?: number | null;
}

export interface Workflow {
  id: number;
  code: string;
  name: string;
  version: number;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  inFlightRequests: number;
  totalRequests: number;
  steps: WorkflowStep[];
}

export type ImportStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'COMPLETED_WITH_ERRORS' | 'FAILED';

export interface ImportJob {
  id: string;
  fileName: string;
  fileType: string;
  status: ImportStatus;
  totalRows: number;
  processedRows: number;
  successRows: number;
  failedRows: number;
  skippedRows: number;
  progressPercent: number;
  errorMessage: string | null;
  uploadedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ImportRowResult {
  rowNumber: number;
  outcome: 'FAILED' | 'SKIPPED';
  data: Record<string, string>;
  errors: string;
}
