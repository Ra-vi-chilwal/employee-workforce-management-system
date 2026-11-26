import { ApiRouter } from '../../common/apiRouter';
import { z } from '../../common/openapi';
import { Roles } from '../../common/roles';
import { IdParams } from '../../common/validation';
import {
  CreateDepartmentSchema, DepartmentSchema, ListDepartmentsQuery, UpdateDepartmentSchema,
} from './departments.schemas';
import * as svc from './departments.service';

const api = new ApiRouter('/departments', 'Departments');

api.get('/', { summary: 'List departments (flat)', query: ListDepartmentsQuery, response: z.array(DepartmentSchema) },
  async (req) => svc.listDepartments((req.query as any).includeInactive));

api.get('/tree', { summary: 'Department hierarchy as a tree', query: ListDepartmentsQuery },
  async (req) => svc.getDepartmentTree((req.query as any).includeInactive));

api.get('/:id', { summary: 'Get a department', params: IdParams, response: DepartmentSchema, errors: [401, 404] },
  async (req) => svc.getDepartment(Number(req.params.id)));

api.post('/', { summary: 'Create a department', roles: [Roles.HR_ADMIN], body: CreateDepartmentSchema, response: DepartmentSchema, errors: [401, 403, 409, 422] },
  async (req) => svc.createDepartment(req.body));

api.patch('/:id', {
  summary: 'Rename or move a department',
  description: 'Moving under itself or one of its own sub-departments is rejected (DEPARTMENT_CYCLE).',
  roles: [Roles.HR_ADMIN], params: IdParams, body: UpdateDepartmentSchema, response: DepartmentSchema, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.updateDepartment(Number(req.params.id), req.body));

api.post('/:id/deactivate', {
  summary: 'Deactivate a department',
  description: 'Rejected with DEPARTMENT_IN_USE while it has active employees or active sub-departments.',
  roles: [Roles.HR_ADMIN], params: IdParams, response: DepartmentSchema, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.deactivateDepartment(Number(req.params.id)));

api.post('/:id/activate', { summary: 'Re-activate a department', roles: [Roles.HR_ADMIN], params: IdParams, response: DepartmentSchema, status: 200, errors: [401, 403, 404, 422] },
  async (req) => svc.activateDepartment(Number(req.params.id)));

export const departmentsRouter = api.router;
