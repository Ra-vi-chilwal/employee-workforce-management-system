import { ApiRouter } from '../../common/apiRouter';
import { currentUser } from '../../common/http';
import { z } from '../../common/openapi';
import { Roles } from '../../common/roles';
import { IdParams } from '../../common/validation';
import * as svc from './hierarchy.service';

/** Mounted under /employees (the reporting endpoints are about employees). */
const api = new ApiRouter('/employees', 'Reporting hierarchy');

api.get('/:id/direct-reports', {
  summary: "Employee's direct reports",
  description: 'HR: anyone. Manager: self or someone in their team. Employee: self only.',
  params: IdParams, errors: [401, 403, 404],
}, async (req) => svc.directReports(currentUser(req), Number(req.params.id)));

api.get('/:id/reporting-tree', {
  summary: 'All direct and indirect reports as a nested tree',
  params: IdParams, errors: [401, 403, 404],
}, async (req) => svc.reportingTree(currentUser(req), Number(req.params.id)));

api.get('/:id/reporting-line', {
  summary: 'Chain of managers from the employee to the top',
  params: IdParams, errors: [401, 403, 404],
}, async (req) => svc.reportingLine(currentUser(req), Number(req.params.id)));

api.put('/:id/manager', {
  summary: "Set or clear an employee's manager",
  description: 'Rejects SELF_REPORTING, CIRCULAR_REPORTING (direct or indirect) and INACTIVE_MANAGER with 422.',
  roles: [Roles.HR_ADMIN], params: IdParams,
  body: z.object({ managerId: z.number().int().positive().nullable() }).strict().openapi('SetManager'),
  errors: [401, 403, 404, 422],
}, async (req) => {
  await svc.changeManager(Number(req.params.id), req.body.managerId, currentUser(req).employeeId);
  return { employeeId: Number(req.params.id), managerId: req.body.managerId };
});

export const hierarchyRouter = api.router;

const org = new ApiRouter('/org', 'Reporting hierarchy');
org.get('/chart', {
  summary: 'Role-scoped organization chart',
  description: 'HR: whole organization. Manager: own subtree. Employee: own reporting line.',
  query: z.object({ includeInactive: z.enum(['true', 'false']).default('false') }),
}, async (req) => svc.orgChart(currentUser(req), (req.query as any).includeInactive === 'true'));

export const orgRouter = org.router;
