import request from 'supertest';
import { app, idOf, login } from '../helpers/api';
import { closePool, resetDatabase, users } from '../helpers/testDb';

beforeAll(resetDatabase);
afterAll(closePool);

describe('role gates on every protected API', () => {
  it('rejects unauthenticated calls with 401', async () => {
    for (const url of ['/api/employees', '/api/departments', '/api/positions', '/api/leave/requests', '/api/imports', '/api/org/chart']) {
      expect((await request(app).get(url)).status).toBe(401);
    }
  });

  it('only HR can perform master-data and configuration writes', async () => {
    const employee = await login(users.employee);
    const manager = await login(users.manager);
    const ananya = await idOf('employees', 'EMP00005');

    const forbidden = [
      employee.post('/api/employees', {}),
      manager.patch(`/api/employees/${ananya}`, { version: 1, firstName: 'X' }),
      manager.post(`/api/employees/${ananya}/deactivate`),
      manager.put(`/api/employees/${ananya}/manager`, { managerId: null }),
      employee.post('/api/departments', { code: 'X1', name: 'X' }),
      manager.post('/api/positions', { code: 'X1', title: 'X', departmentId: 1 }),
      manager.post('/api/positions/1/assignments', { employeeId: ananya, startDate: '2027-01-01' }),
      employee.put('/api/workflows/LEAVE', { steps: [{ name: 'x', approverType: 'ROLE', approverRole: 'HR_ADMIN' }] }),
      manager.post('/api/imports'),
      manager.get('/api/imports'),
      employee.get(`/api/employees/${ananya}/audit`),
    ];
    for (const res of await Promise.all(forbidden)) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });
});

describe('employee visibility is scoped by role (data-level checks)', () => {
  it('a Manager can read direct and indirect reports, but not employees outside the team', async () => {
    const vikram = await login(users.manager); // manages Ananya, Rohan, Kavya
    const arjun = await login(users.seniorManager); // manages Vikram (and indirectly his team), Sameer, Isha

    expect((await vikram.get(`/api/employees/${await idOf('employees', 'EMP00005')}`)).status).toBe(200);
    expect((await arjun.get(`/api/employees/${await idOf('employees', 'EMP00005')}`)).status).toBe(200); // indirect

    const outside = await vikram.get(`/api/employees/${await idOf('employees', 'EMP00008')}`); // Sameer reports to Arjun
    expect(outside.status).toBe(403);
    expect(outside.body.error.code).toBe('OUT_OF_SCOPE');

    expect((await vikram.get(`/api/employees/${await idOf('employees', 'EMP00003')}`)).status).toBe(403); // own manager
  });

  it('never returns restricted personal fields to a Manager', async () => {
    const vikram = await login(users.manager);
    const res = await vikram.get(`/api/employees/${await idOf('employees', 'EMP00005')}`);
    expect(res.status).toBe(200);
    for (const field of ['homeAddress', 'dateOfBirth', 'personalEmail', 'emergencyContactName', 'emergencyContactPhone']) {
      expect(res.body).not.toHaveProperty(field);
    }
    // ...but the employee themself and HR do see them
    const self = await (await login(users.employee)).get('/api/employees/me');
    expect(self.body.homeAddress).toEqual(expect.any(String));
    const hr = await (await login(users.hrAdmin)).get(`/api/employees/${await idOf('employees', 'EMP00005')}`);
    expect(hr.body.homeAddress).toEqual(expect.any(String));
  });

  it('an Employee can read only their own record', async () => {
    const ananya = await login(users.employee);
    expect((await ananya.get(`/api/employees/${await idOf('employees', 'EMP00006')}`)).status).toBe(403);
    const list = await ananya.get('/api/employees');
    expect(list.body.items.map((e: any) => e.employeeCode)).toEqual(['EMP00005']);
  });

  it('listing is scoped: HR = everyone, Manager = self + team, Employee = self', async () => {
    const codes = async (email: string) =>
      ((await (await login(email)).get('/api/employees?pageSize=100')).body.items as any[]).map((e) => e.employeeCode).sort();

    expect(await codes(users.hrAdmin)).toHaveLength(9);
    expect(await codes(users.manager)).toEqual(['EMP00004', 'EMP00005', 'EMP00006', 'EMP00007']);
    expect(await codes(users.seniorManager)).toEqual(['EMP00003', 'EMP00004', 'EMP00005', 'EMP00006', 'EMP00007', 'EMP00008', 'EMP00009']);
  });

  it('a Manager cannot widen the scope with search or filters', async () => {
    const vikram = await login(users.manager);
    const res = await vikram.get('/api/employees?q=sameer');
    expect(res.body.total).toBe(0);
  });

  it('supports server-side search, filter, sort and pagination', async () => {
    const hr = await login(users.hrAdmin);
    expect((await hr.get('/api/employees?q=kavya')).body.items.map((e: any) => e.firstName)).toEqual(['Kavya']);

    const plt = await idOf('departments', 'ENG-PLT');
    const byDept = await hr.get(`/api/employees?departmentId=${plt}&pageSize=100`);
    expect(byDept.body.items.every((e: any) => e.department.code === 'ENG-PLT')).toBe(true);

    const page = await hr.get('/api/employees?pageSize=4&page=2&sortBy=employeeCode&sortDir=desc');
    expect(page.body).toMatchObject({ total: 9, page: 2, pageSize: 4, totalPages: 3 });
    expect(page.body.items[0].employeeCode).toBe('EMP00005');

    expect((await hr.get('/api/employees?status=INACTIVE')).body.total).toBe(0);
    expect((await hr.get('/api/employees?sortBy=password')).status).toBe(422);
  });
});

describe('leave visibility', () => {
  it('only HR can list all requests; employees cannot see team requests', async () => {
    expect((await (await login(users.employee)).get('/api/leave/requests?scope=all')).status).toBe(403);
    expect((await (await login(users.employee)).get('/api/leave/requests?scope=team')).status).toBe(403);
    expect((await (await login(users.manager)).get('/api/leave/requests?scope=all')).status).toBe(403);
    expect((await (await login(users.hrAdmin)).get('/api/leave/requests?scope=all')).status).toBe(200);
  });

  it("a Manager cannot read the balance of someone outside their team", async () => {
    const vikram = await login(users.manager);
    expect((await vikram.get(`/api/leave/balances?employeeId=${await idOf('employees', 'EMP00008')}`)).status).toBe(403);
    expect((await vikram.get(`/api/leave/balances?employeeId=${await idOf('employees', 'EMP00005')}`)).status).toBe(200);
  });
});
