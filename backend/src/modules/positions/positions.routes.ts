import { ApiRouter } from '../../common/apiRouter';
import { currentUser } from '../../common/http';
import { z } from '../../common/openapi';
import { Roles } from '../../common/roles';
import { IdParams, pageSchema } from '../../common/validation';
import {
  AssignPositionSchema, AssignmentSchema, CreatePositionSchema, EndAssignmentSchema, ListPositionsQuery,
  PositionSchema, UpdatePositionSchema,
} from './positions.schemas';
import * as svc from './positions.service';

const api = new ApiRouter('/positions', 'Positions');

api.get('/', {
  summary: 'List positions',
  description: 'Use vacant=true to list vacant positions.',
  query: ListPositionsQuery, response: pageSchema(PositionSchema),
}, async (req) => svc.listPositions(req.query as any));

api.get('/:id', { summary: 'Get a position with its current holder', params: IdParams, response: PositionSchema, errors: [401, 404] },
  async (req) => svc.getPosition(Number(req.params.id)));

api.post('/', { summary: 'Create a position', roles: [Roles.HR_ADMIN], body: CreatePositionSchema, response: PositionSchema, errors: [401, 403, 409, 422] },
  async (req) => svc.createPosition(req.body));

api.patch('/:id', { summary: 'Update a position', roles: [Roles.HR_ADMIN], params: IdParams, body: UpdatePositionSchema, response: PositionSchema, errors: [401, 403, 404, 409, 422] },
  async (req) => svc.updatePosition(Number(req.params.id), req.body));

api.get('/:id/assignments', { summary: 'Assignment history of a position', roles: [Roles.HR_ADMIN], params: IdParams, response: z.array(AssignmentSchema), errors: [401, 403, 404] },
  async (req) => svc.positionHistory(Number(req.params.id)));

api.post('/:id/assignments', {
  summary: 'Assign an employee to this position',
  description:
    'Ends the employee\'s current assignment in the same transaction. If the position is already held - including when ' +
    'two requests race for the same vacant position - responds 409 POSITION_OCCUPIED.',
  roles: [Roles.HR_ADMIN], params: IdParams, body: AssignPositionSchema, response: AssignmentSchema, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.assignPosition(Number(req.params.id), req.body.employeeId, req.body.startDate, currentUser(req).employeeId));

export const positionsRouter = api.router;

// --- /assignments/:id/end lives on its own small router -----------------------------
const assignments = new ApiRouter('/assignments', 'Positions');
assignments.post('/:id/end', {
  summary: 'End an active position assignment',
  roles: [Roles.HR_ADMIN], params: IdParams, body: EndAssignmentSchema, response: AssignmentSchema, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.endAssignment(Number(req.params.id), req.body.endDate, req.body.reason, currentUser(req).employeeId));

export const assignmentsRouter = assignments.router;
