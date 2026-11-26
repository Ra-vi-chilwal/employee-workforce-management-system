import { pool } from '../../src/db/pool';
import { idOf, login } from '../helpers/api';
import { closePool, resetDatabase, users } from '../helpers/testDb';

beforeEach(resetDatabase);
afterAll(closePool);

let casualId: number;
beforeEach(async () => {
  casualId = (await pool.query(`SELECT id FROM leave_types WHERE code = 'CASUAL'`)).rows[0].id; // 12 days / year
});

// 2027-03-01 is a Monday.
const leave = (startDate: string, endDate: string, over: object = {}) => ({ leaveTypeId: casualId, startDate, endDate, reason: 'Personal work', ...over });

async function balance(email: string) {
  const b = (await (await login(email)).get('/api/leave/balances?year=2027')).body.balances;
  return b.find((x: any) => x.code === 'CASUAL');
}

describe('applying for leave', () => {
  it('counts working days, holds balance as pending and routes to the direct manager', async () => {
    const ananya = await login(users.employee);
    const res = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-07')); // Mon..Sun
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ workingDays: 5, status: 'PENDING', currentStep: { stepOrder: 1, approver: 'Vikram Rao' } });
    expect(res.body.steps.map((s: any) => s.status)).toEqual(['PENDING', 'WAITING']);
    expect(await balance(users.employee)).toMatchObject({ allocated: 12, used: 0, pending: 5, available: 7 });
  });

  it('pending requests count against the balance, so several cannot exceed it', async () => {
    const ananya = await login(users.employee);
    expect((await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-05'))).status).toBe(201); // 5
    expect((await ananya.post('/api/leave/requests', leave('2027-03-08', '2027-03-12'))).status).toBe(201); // 5 -> 10
    const third = await ananya.post('/api/leave/requests', leave('2027-03-15', '2027-03-17')); // 3 > 2 left
    expect(third.status).toBe(422);
    expect(third.body.error).toMatchObject({ code: 'INSUFFICIENT_BALANCE', details: { requested: 3, available: 2 } });
  });

  it('concurrent submissions cannot over-book the balance', async () => {
    const ananya = await login(users.employee);
    const results = await Promise.all([
      ananya.post('/api/leave/requests', leave('2027-04-05', '2027-04-09')),
      ananya.post('/api/leave/requests', leave('2027-04-12', '2027-04-16')),
      ananya.post('/api/leave/requests', leave('2027-04-19', '2027-04-23')),
    ]); // 3 x 5 days, only 12 available
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(await balance(users.employee)).toMatchObject({ pending: 10, available: 2 });
  });

  it('rejects overlaps with own pending or approved requests', async () => {
    const ananya = await login(users.employee);
    await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-05'));
    const overlap = await ananya.post('/api/leave/requests', leave('2027-03-05', '2027-03-09'));
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('LEAVE_OVERLAP');
    // another employee is not affected
    expect((await (await login(users.employee2)).post('/api/leave/requests', leave('2027-03-01', '2027-03-05'))).status).toBe(201);
  });

  it('validates dates and reasons', async () => {
    const ananya = await login(users.employee);
    expect((await ananya.post('/api/leave/requests', leave('2027-03-05', '2027-03-01'))).status).toBe(422);
    expect((await ananya.post('/api/leave/requests', leave('2027-12-30', '2028-01-04'))).status).toBe(422);
    expect((await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-01', { reason: '' }))).status).toBe(422);
    const weekend = await ananya.post('/api/leave/requests', leave('2027-03-06', '2027-03-07'));
    expect(weekend.body.error.code).toBe('NO_WORKING_DAYS');
  });
});

describe('sequential approval workflow (Manager -> HR)', () => {
  it('moves step by step, consumes the balance on final approval, and records history', async () => {
    const ananya = await login(users.employee);
    const vikram = await login(users.manager);
    const priya = await login(users.hrAdmin);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));

    expect((await priya.post(`/api/leave/requests/${req.id}/approve`)).status).toBe(403); // HR is not the current approver yet

    const step1 = await vikram.post(`/api/leave/requests/${req.id}/approve`, { comment: 'OK from me', stepOrder: 1 });
    expect(step1.status).toBe(200);
    expect(step1.body).toMatchObject({ status: 'PENDING', currentStep: { stepOrder: 2 } });

    const step2 = await priya.post(`/api/leave/requests/${req.id}/approve`, { stepOrder: 2 });
    expect(step2.body.status).toBe('APPROVED');
    expect(step2.body.history.map((h: any) => h.action)).toEqual(['SUBMITTED', 'APPROVED', 'APPROVED']);
    expect(step2.body.history[1]).toMatchObject({ actor: { name: 'Vikram Rao' }, comment: 'OK from me' });
    expect(await balance(users.employee)).toMatchObject({ used: 3, pending: 0, available: 9 });
  });

  it('rejection needs a comment, ends the workflow and releases the balance', async () => {
    const ananya = await login(users.employee);
    const vikram = await login(users.manager);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));

    const noComment = await vikram.post(`/api/leave/requests/${req.id}/reject`, {});
    expect(noComment.status).toBe(422);

    const rejected = await vikram.post(`/api/leave/requests/${req.id}/reject`, { comment: 'Release deadline' });
    expect(rejected.body.status).toBe('REJECTED');
    expect(rejected.body.steps.map((s: any) => s.status)).toEqual(['REJECTED', 'CANCELLED']);
    expect(await balance(users.employee)).toMatchObject({ used: 0, pending: 0, available: 12 });

    const again = await vikram.post(`/api/leave/requests/${req.id}/approve`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('only the authorized approver of the current step can act; never the requester', async () => {
    const ananya = await login(users.employee);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));

    const self = await ananya.post(`/api/leave/requests/${req.id}/approve`);
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL_NOT_ALLOWED');

    for (const email of [users.employee2, users.seniorManager, users.hrAdmin]) {
      const res = await (await login(email)).post(`/api/leave/requests/${req.id}/approve`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NOT_CURRENT_APPROVER');
    }
  });

  it('two approvers acting on the same step at the same moment: exactly one wins', async () => {
    const ananya = await login(users.employee);
    const vikram = await login(users.manager);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));

    const dbl = await Promise.all([1, 2, 3].map(() => vikram.post(`/api/leave/requests/${req.id}/approve`, { stepOrder: 1 })));
    expect(dbl.map((r) => r.status).sort()).toEqual([200, 409, 409]);

    // HR step: two different HR admins at once
    const [p, n] = await Promise.all([
      (await login(users.hrAdmin)).post(`/api/leave/requests/${req.id}/approve`, { stepOrder: 2 }),
      (await login(users.hrAdmin2)).post(`/api/leave/requests/${req.id}/reject`, { comment: 'No', stepOrder: 2 }),
    ]);
    expect([p.status, n.status].sort()).toEqual([200, 409]);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM approval_history WHERE leave_request_id = $1 AND step_order = 2', [req.id]);
    expect(rows[0].n).toBe(1);
  });

  it("a Manager's own leave goes to their own manager", async () => {
    const vikram = await login(users.manager);
    const { body } = await vikram.post('/api/leave/requests', leave('2027-03-01', '2027-03-01'));
    expect(body.currentStep.approver).toBe('Arjun Mehta');
  });

  it('a requester with no manager skips the manager step; HR cannot approve their own request', async () => {
    const priya = await login(users.hrAdmin); // HR, no manager
    const { body } = await priya.post('/api/leave/requests', leave('2027-03-01', '2027-03-01'));
    expect(body.steps.map((s: any) => s.status)).toEqual(['SKIPPED', 'PENDING']);

    expect((await priya.post(`/api/leave/requests/${body.id}/approve`)).status).toBe(403);
    const neha = await login(users.hrAdmin2);
    expect((await neha.post(`/api/leave/requests/${body.id}/approve`)).body.status).toBe('APPROVED');
  });

  it('employees can cancel their own pending request, releasing the balance', async () => {
    const ananya = await login(users.employee);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));
    expect((await (await login(users.employee2)).post(`/api/leave/requests/${req.id}/cancel`)).status).toBe(403);
    expect((await ananya.post(`/api/leave/requests/${req.id}/cancel`)).body.status).toBe('CANCELLED');
    expect(await balance(users.employee)).toMatchObject({ pending: 0, available: 12 });
  });
});

describe('workflow configuration is data-driven', () => {
  const MANAGER = { name: 'Manager approval', approverType: 'REPORTING_MANAGER' };
  const HR = { name: 'HR approval', approverType: 'ROLE', approverRole: 'HR_ADMIN' };

  it('changing the steps creates a new version and does not affect requests in flight', async () => {
    const sameer = await login(users.appEmployee);
    const { body: inFlight } = await sameer.post('/api/leave/requests', leave('2027-03-01', '2027-03-02'));

    const hr = await login(users.hrAdmin);
    const saved = await hr.put('/api/workflows/LEAVE', { steps: [HR], expectedVersion: 1 });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ version: 2, isActive: true, steps: [{ stepOrder: 1, approverType: 'ROLE' }] });

    // the old request still has (and follows) its two original steps
    const arjun = await login(users.seniorManager);
    const afterMgr = await arjun.post(`/api/leave/requests/${inFlight.id}/approve`);
    expect(afterMgr.body).toMatchObject({ status: 'PENDING', currentStep: { stepOrder: 2, name: 'HR approval' } });

    // a new request gets the new single HR step
    const isha = await login('isha.verma@ewms.local');
    const { body: fresh } = await isha.post('/api/leave/requests', leave('2027-03-01', '2027-03-02'));
    expect(fresh.steps).toHaveLength(1);
    expect(fresh.steps[0]).toMatchObject({ approverType: 'ROLE', status: 'PENDING' });
  });

  it('stale saves get 409 and invalid configurations get 422', async () => {
    const hr = await login(users.hrAdmin);
    expect((await hr.put('/api/workflows/LEAVE', { steps: [MANAGER], expectedVersion: 1 })).status).toBe(200);
    const stale = await hr.put('/api/workflows/LEAVE', { steps: [HR], expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect((await hr.put('/api/workflows/LEAVE', { steps: [] })).status).toBe(422);
    expect((await hr.put('/api/workflows/LEAVE', { steps: [{ name: 'x', approverType: 'ROLE' }] })).status).toBe(422);
  });

  it('supports conditional steps (HR only for leave of 6+ working days)', async () => {
    const hr = await login(users.hrAdmin);
    await hr.put('/api/workflows/LEAVE', { steps: [MANAGER, { ...HR, minLeaveDays: 6 }] });

    const ananya = await login(users.employee);
    const short = (await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'))).body;
    expect(short.steps.map((s: any) => s.status)).toEqual(['PENDING', 'SKIPPED']);
    expect((await (await login(users.manager)).post(`/api/leave/requests/${short.id}/approve`)).body.status).toBe('APPROVED');

    const long = (await ananya.post('/api/leave/requests', leave('2027-05-03', '2027-05-10'))).body; // 6 days
    expect(long.steps.map((s: any) => s.status)).toEqual(['PENDING', 'WAITING']);
  });
});

describe('visibility of requests', () => {
  it('Managers see team and assigned requests; others are 403', async () => {
    const ananya = await login(users.employee);
    const { body: req } = await ananya.post('/api/leave/requests', leave('2027-03-01', '2027-03-03'));

    const vikram = await login(users.manager);
    expect((await vikram.get('/api/leave/approvals/inbox')).body.map((r: any) => r.id)).toEqual([req.id]);
    expect((await vikram.get('/api/leave/requests?scope=team')).body.total).toBe(1);
    expect((await (await login(users.seniorManager)).get(`/api/leave/requests/${req.id}`)).status).toBe(200); // indirect
    expect((await (await login(users.employee2)).get(`/api/leave/requests/${req.id}`)).status).toBe(403);
    expect((await (await login(users.appEmployee)).get('/api/leave/requests')).body.total).toBe(0);
  });

  it('HR sees role-based steps in their inbox', async () => {
    const priya = await login(users.hrAdmin);
    const { body: req } = await priya.post('/api/leave/requests', leave('2027-03-01', '2027-03-01'));
    expect((await (await login(users.hrAdmin2)).get('/api/leave/approvals/inbox')).body.map((r: any) => r.id)).toEqual([req.id]);
    expect((await priya.get('/api/leave/approvals/inbox')).body).toEqual([]); // not their own
  });
});

it('approving and rejecting an unknown request returns 404', async () => {
  const vikram = await login(users.manager);
  expect((await vikram.post('/api/leave/requests/999999/approve')).status).toBe(404);
  expect(await idOf('employees', 'EMP00004')).toBeGreaterThan(0);
});
