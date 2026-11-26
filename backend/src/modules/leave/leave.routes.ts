import { ApiRouter } from '../../common/apiRouter';
import { currentUser } from '../../common/http';
import { z } from '../../common/openapi';
import { IdParams } from '../../common/validation';
import { ApplyLeaveSchema, ApproveSchema, BalanceQuery, ListLeaveQuery, RejectSchema } from './leave.schemas';
import * as svc from './leave.service';

const api = new ApiRouter('/leave', 'Leave');

api.get('/types', { summary: 'Active leave types' }, async () => svc.listLeaveTypes());

api.get('/balances', {
  summary: 'Leave balances (allocated / used / pending / available)',
  description: 'Defaults to the caller. HR: any employee. Manager: self or team.',
  query: BalanceQuery, errors: [401, 403, 404],
}, async (req) => {
  const q = req.query as any;
  return svc.getBalances(currentUser(req), q.employeeId, q.year);
});

api.post('/requests', {
  summary: 'Apply for leave (for yourself)',
  description:
    'Counts working days (Mon-Fri). Rejects overlaps with your pending/approved requests (409 LEAVE_OVERLAP) and ' +
    'requests exceeding the available balance, where pending requests count against it (422 INSUFFICIENT_BALANCE).',
  body: ApplyLeaveSchema, errors: [401, 409, 422],
}, async (req) => svc.applyLeave(currentUser(req), req.body));

api.get('/requests', {
  summary: 'List leave requests',
  description: "scope=mine (default) | assigned (where I'm an approver) | team (Manager: direct+indirect reports) | all (HR).",
  query: ListLeaveQuery, errors: [401, 403],
}, async (req) => svc.listLeaveRequests(currentUser(req), req.query as any));

api.get('/requests/:id', {
  summary: 'Leave request with its approval steps and audit history',
  params: IdParams, errors: [401, 403, 404],
}, async (req) => svc.getLeaveRequest(currentUser(req), Number(req.params.id)));

api.post('/requests/:id/approve', {
  summary: 'Approve the current step',
  description: 'Only the current step\'s approver; never the requester. Concurrent/duplicate actions get 409.',
  params: IdParams, body: ApproveSchema, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.actOnLeave(currentUser(req), Number(req.params.id), 'APPROVE', req.body));

api.post('/requests/:id/reject', {
  summary: 'Reject the request at the current step (comment required)',
  params: IdParams, body: RejectSchema, status: 200, errors: [401, 403, 404, 409, 422],
}, async (req) => svc.actOnLeave(currentUser(req), Number(req.params.id), 'REJECT', req.body));

api.post('/requests/:id/cancel', {
  summary: 'Cancel your own pending request',
  params: IdParams,
  body: z.object({ reason: z.string().trim().max(1000).optional() }).strict(),
  status: 200, errors: [401, 403, 404, 409],
}, async (req) => svc.cancelLeave(currentUser(req), Number(req.params.id), req.body.reason));

api.get('/approvals/inbox', { summary: 'Requests awaiting my action' }, async (req) => svc.approvalInbox(currentUser(req)));

export const leaveRouter = api.router;
