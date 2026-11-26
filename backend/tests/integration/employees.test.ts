import request from 'supertest';
import { pool } from '../../src/db/pool';
import { app, idOf, login } from '../helpers/api';
import { closePool, resetDatabase, SEED_PASSWORD, users } from '../helpers/testDb';

beforeEach(resetDatabase);
afterAll(closePool);

const newEmployee = (over: object = {}) => ({
  employeeCode: 'EMP20001',
  firstName: 'New',
  lastName: 'Hire',
  email: 'new.hire@ewms.local',
  dateOfJoining: '2026-01-05',
  departmentId: 3,
  ...over,
});

describe('HR employee management', () => {
  it('creates an employee with manager, position and a login', async () => {
    const hr = await login(users.hrAdmin);
    const res = await hr.post('/api/employees', newEmployee({
      departmentId: await idOf('departments', 'ENG-PLT'),
      managerId: await idOf('employees', 'EMP00004'),
      positionId: await idOf('positions', 'PLT-SWE-4'),
      account: { role: 'EMPLOYEE', password: 'Welcome@123' },
    }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ employeeCode: 'EMP20001', manager: { employeeCode: 'EMP00004' }, position: { code: 'PLT-SWE-4' }, role: 'EMPLOYEE' });

    const loginRes = await request(app).post('/api/auth/login').send({ email: 'new.hire@ewms.local', password: 'Welcome@123' });
    expect(loginRes.status).toBe(200);
  });

  it('rejects duplicate employee IDs and emails (case-insensitive) with 409', async () => {
    const hr = await login(users.hrAdmin);
    const dupCode = await hr.post('/api/employees', newEmployee({ employeeCode: 'emp00005' }));
    expect(dupCode.status).toBe(409);
    expect(dupCode.body.error.code).toBe('DUPLICATE_EMPLOYEE_CODE');

    const dupEmail = await hr.post('/api/employees', newEmployee({ email: users.employee.toUpperCase() }));
    expect(dupEmail.status).toBe(409);
    expect(dupEmail.body.error.code).toBe('DUPLICATE_EMAIL');
  });

  it('validates input and references', async () => {
    const hr = await login(users.hrAdmin);
    const bad = await hr.post('/api/employees', newEmployee({ email: 'nope', dateOfJoining: '2026-02-30' }));
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.map((d: any) => d.path).sort()).toEqual(['dateOfJoining', 'email']);

    const unknownField = await hr.post('/api/employees', newEmployee({ salary: 1 }));
    expect(unknownField.status).toBe(422);

    const fin = await idOf('departments', 'FIN');
    await pool.query('UPDATE departments SET is_active = false WHERE id = $1', [fin]);
    const inactiveDept = await hr.post('/api/employees', newEmployee({ departmentId: fin }));
    expect(inactiveDept.status).toBe(422);
    expect(inactiveDept.body.error.code).toBe('INVALID_DEPARTMENT');
  });

  it('uses optimistic locking: a stale version gets 409', async () => {
    const hr = await login(users.hrAdmin);
    const id = await idOf('employees', 'EMP00005');
    const { body: emp } = await hr.get(`/api/employees/${id}`);

    expect((await hr.patch(`/api/employees/${id}`, { version: emp.version, lastName: 'Iyer-Rao' })).status).toBe(200);
    const stale = await hr.patch(`/api/employees/${id}`, { version: emp.version, lastName: 'Other' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
  });

  it('records an audit trail of changes', async () => {
    const hr = await login(users.hrAdmin);
    const id = await idOf('employees', 'EMP00005');
    const { body: emp } = await hr.get(`/api/employees/${id}`);
    await hr.patch(`/api/employees/${id}`, { version: emp.version, lastName: 'Changed' });
    const audit = await hr.get(`/api/employees/${id}/audit`);
    expect(audit.body[0]).toMatchObject({ action: 'UPDATED', changes: { lastName: { from: 'Iyer', to: 'Changed' } } });
  });
});

describe('self-service updates', () => {
  it('allows only permitted personal fields', async () => {
    const me = await login(users.employee);
    const ok = await me.patch('/api/employees/me', { phone: '+91-9000000000', homeAddress: 'New address' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ phone: '+91-9000000000', homeAddress: 'New address' });

    for (const body of [{ email: 'hacker@x.com' }, { departmentId: 1 }, { employmentStatus: 'ACTIVE' }, { phone: '+91-1', managerId: null }]) {
      const res = await me.patch('/api/employees/me', body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('FIELD_NOT_EDITABLE');
    }
    // nothing changed by the rejected attempts
    const { rows } = await pool.query('SELECT email FROM employees WHERE employee_code = $1', ['EMP00005']);
    expect(rows[0].email).toBe(users.employee);
  });
});

describe('deactivation (soft delete)', () => {
  it('re-homes reports, ends the position, re-routes approvals, cancels own pending leave and blocks login', async () => {
    const hr = await login(users.hrAdmin);
    const vikramId = await idOf('employees', 'EMP00004');
    const arjunId = await idOf('employees', 'EMP00003');

    // Rohan has a pending request waiting on Vikram; Vikram has his own pending request.
    const rohan = await login(users.employee2);
    const types = (await rohan.get('/api/leave/types')).body;
    const rohanReq = await rohan.post('/api/leave/requests', { leaveTypeId: types[0].id, startDate: '2027-06-07', endDate: '2027-06-08', reason: 'Family event' });
    const vikram = await login(users.manager);
    const vikramReq = await vikram.post('/api/leave/requests', { leaveTypeId: types[0].id, startDate: '2027-06-07', endDate: '2027-06-08', reason: 'Trip' });

    const res = await hr.post(`/api/employees/${vikramId}/deactivate`);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ reportsReassignedTo: arjunId, reportsReassigned: 3, approvalsReassigned: 1, requestsCancelled: 1 });
    expect(res.body.employee).toMatchObject({ employmentStatus: 'INACTIVE', position: null });

    const { rows: reports } = await pool.query('SELECT DISTINCT manager_id FROM employees WHERE employee_code IN ($1, $2, $3)', ['EMP00005', 'EMP00006', 'EMP00007']);
    expect(reports).toEqual([{ manager_id: arjunId }]);

    const rerouted = await hr.get(`/api/leave/requests/${rohanReq.body.id}`);
    expect(rerouted.body.steps[0].assignee.id).toBe(arjunId);
    expect(rerouted.body.history.map((h: any) => h.action)).toContain('REASSIGNED');

    expect((await hr.get(`/api/leave/requests/${vikramReq.body.id}`)).body.status).toBe('CANCELLED');

    // history preserved: the ended assignment is still there
    const positions = await hr.get(`/api/employees/${vikramId}/positions`);
    expect(positions.body[0]).toMatchObject({ isActive: false, endReason: 'Employee deactivated' });

    const loginRes = await request(app).post('/api/auth/login').send({ email: users.manager, password: SEED_PASSWORD });
    expect(loginRes.status).toBe(401);
  });

  it('cannot deactivate yourself and cannot deactivate twice', async () => {
    const hr = await login(users.hrAdmin);
    expect((await hr.post(`/api/employees/${await idOf('employees', 'EMP00001')}/deactivate`)).status).toBe(422);
    const id = await idOf('employees', 'EMP00009');
    expect((await hr.post(`/api/employees/${id}/deactivate`)).status).toBe(200);
    expect((await hr.post(`/api/employees/${id}/deactivate`)).status).toBe(409);
    expect((await hr.post(`/api/employees/${id}/activate`)).status).toBe(200);
  });
});

describe('departments', () => {
  it('cannot be made a child of itself or of its own sub-department', async () => {
    const hr = await login(users.hrAdmin);
    const eng = await idOf('departments', 'ENG');
    const plt = await idOf('departments', 'ENG-PLT');
    const self = await hr.patch(`/api/departments/${eng}`, { parentId: eng });
    const sub = await hr.patch(`/api/departments/${eng}`, { parentId: plt });
    for (const res of [self, sub]) {
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('DEPARTMENT_CYCLE');
    }
    expect((await hr.patch(`/api/departments/${plt}`, { parentId: await idOf('departments', 'CORP') })).status).toBe(200);
  });

  it('cannot be deactivated while it has active employees or active sub-departments', async () => {
    const hr = await login(users.hrAdmin);
    const withEmployees = await hr.post(`/api/departments/${await idOf('departments', 'ENG-PLT')}/deactivate`);
    expect(withEmployees.status).toBe(422);
    expect(withEmployees.body.error).toMatchObject({ code: 'DEPARTMENT_IN_USE', details: { activeEmployees: 4, activeSubDepartments: 0 } });

    const withChildren = await hr.post(`/api/departments/${await idOf('departments', 'CORP')}/deactivate`);
    expect(withChildren.body.error.details.activeSubDepartments).toBe(3);

    expect((await hr.post(`/api/departments/${await idOf('departments', 'FIN')}/deactivate`)).status).toBe(200);
  });

  it('rejects duplicate department codes', async () => {
    const hr = await login(users.hrAdmin);
    const res = await hr.post('/api/departments', { code: 'eng', name: 'Another' });
    expect(res.status).toBe(409);
  });
});
