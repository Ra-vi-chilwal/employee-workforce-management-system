import { ApiRouter } from '../../common/apiRouter';
import { currentUser } from '../../common/http';
import { z } from '../../common/openapi';
import { Roles } from '../../common/roles';
import * as svc from './workflows.service';

const CodeParams = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z_]{2,30}$/) });

const StepSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    approverType: z.enum(['REPORTING_MANAGER', 'ROLE']),
    approverRole: z.enum(['HR_ADMIN', 'MANAGER', 'EMPLOYEE']).nullable().optional(),
    minLeaveDays: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .openapi('WorkflowStep');

const SaveWorkflowSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    expectedVersion: z.number().int().positive().optional(),
    steps: z.array(StepSchema).min(1, 'At least one approval step is required').max(10),
  })
  .strict()
  .openapi('SaveWorkflow');

const api = new ApiRouter('/workflows', 'Approval workflow');

api.get('/:code', {
  summary: 'Active workflow configuration (e.g. LEAVE)', params: CodeParams, errors: [401, 404],
}, async (req) => svc.getActiveWorkflow(req.params.code));

api.get('/:code/versions', {
  summary: 'All versions of a workflow, newest first', roles: [Roles.HR_ADMIN], params: CodeParams,
}, async (req) => svc.listVersions(req.params.code));

api.put('/:code', {
  summary: 'Replace the approval steps (creates a new version)',
  description:
    'Steps run in array order. In-flight requests are unaffected: they keep the steps copied at submission time. ' +
    'Pass expectedVersion to get 409 STALE_VERSION if someone else saved first.',
  roles: [Roles.HR_ADMIN], params: CodeParams, body: SaveWorkflowSchema, status: 200, errors: [401, 403, 409, 422],
}, async (req) => svc.saveWorkflow(req.params.code, req.body, currentUser(req).employeeId));

export const workflowsRouter = api.router;
