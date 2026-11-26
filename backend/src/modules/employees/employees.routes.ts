import { ApiRouter } from '../../common/apiRouter';
import { currentUser } from '../../common/http';
import { Roles } from '../../common/roles';
import { IdParams, pageSchema } from '../../common/validation';
import { employeePositionHistory } from '../positions/positions.service';
import {
  CreateEmployeeSchema, EmployeeSchema, ListEmployeesQuery, SelfUpdateSchema, UpdateEmployeeSchema,
} from './employees.schemas';
import * as svc from './employees.service';

const api = new ApiRouter('/employees', 'Employees');

api.get('/', {
  summary: 'Search / filter / sort / paginate employees (role-scoped)',
  description: 'HR: whole organization. Manager: self + direct and indirect reports. Employee: own record only.',
  query: ListEmployeesQuery, response: pageSchema(EmployeeSchema),
}, async (req) => svc.listEmployees(currentUser(req), req.query as any));

// /me routes are declared before /:id so "me" is never parsed as an id.
api.get('/me', { summary: 'My own profile', response: EmployeeSchema },
  async (req) => svc.getEmployee(currentUser(req), currentUser(req).employeeId));

api.patch('/me', {
  summary: 'Update my self-service fields',
  description: 'Allowed: phone, homeAddress, personalEmail, emergencyContactName, emergencyContactPhone. Any other field -> 422 FIELD_NOT_EDITABLE.',
  // The editable-field check runs BEFORE schema validation so the error names the forbidden fields.
  before: [(req, _res, next) => { try { svc.assertOnlySelfServiceFields(req.body); next(); } catch (e) { next(e); } }],
  body: SelfUpdateSchema, response: EmployeeSchema, errors: [401, 422],
}, async (req) => svc.updateSelf(currentUser(req), req.body));

api.get('/:id', {
  summary: 'Get one employee',
  description: 'Data-level check: Managers only for their team (restricted fields stripped), Employees only themselves.',
  params: IdParams, response: EmployeeSchema, errors: [401, 403, 404],
}, async (req) => svc.getEmployee(currentUser(req), Number(req.params.id)));

api.post('/', {
  summary: 'Create an employee', roles: [Roles.HR_ADMIN], body: CreateEmployeeSchema, response: EmployeeSchema, errors: [401, 403, 409, 422],
}, async (req) => svc.createEmployee(currentUser(req), req.body));

api.patch('/:id', {
  summary: 'Update an employee (master data, department, manager, position, role)',
  description: 'Requires the version you loaded; a concurrent edit returns 409 STALE_VERSION.',
  roles: [Roles.HR_ADMIN], params: IdParams, body: UpdateEmployeeSchema, response: EmployeeSchema, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.updateEmployee(currentUser(req), Number(req.params.id), req.body));

api.post('/:id/deactivate', {
  summary: 'Deactivate (soft delete) an employee',
  description: 'Reports move to the employee\'s manager, active position ends, pending approvals are re-routed, own pending leave is cancelled.',
  roles: [Roles.HR_ADMIN], params: IdParams, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.deactivateEmployee(currentUser(req), Number(req.params.id)));

api.post('/:id/activate', {
  summary: 'Re-activate an employee', roles: [Roles.HR_ADMIN], params: IdParams, response: EmployeeSchema, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.activateEmployee(currentUser(req), Number(req.params.id)));

api.get('/:id/positions', {
  summary: "Employee's position assignment history", params: IdParams, errors: [401, 403, 404],
}, async (req) => employeePositionHistory(currentUser(req), Number(req.params.id)));

api.get('/:id/audit', {
  summary: 'Audit trail of changes to the employee record', roles: [Roles.HR_ADMIN], params: IdParams, errors: [401, 403, 404],
}, async (req) => svc.getAuditTrail(Number(req.params.id)));

export const employeesRouter = api.router;
