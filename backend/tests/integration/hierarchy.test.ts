import { pool } from '../../src/db/pool';
import { idOf, login } from '../helpers/api';
import { closePool, resetDatabase, users } from '../helpers/testDb';

beforeEach(resetDatabase);
afterAll(closePool);

// Seeded chain: Ananya (EMP00005) -> Vikram (EMP00004) -> Arjun (EMP00003)
describe('cycle prevention', () => {
  it('rejects self-reporting (A -> A)', async () => {
    const hr = await login(users.hrAdmin);
    const a = await idOf('employees', 'EMP00005');
    const res = await hr.put(`/api/employees/${a}/manager`, { managerId: a });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SELF_REPORTING');
  });

  it('rejects a direct cycle (A -> B and B -> A)', async () => {
    const hr = await login(users.hrAdmin);
    const vikram = await idOf('employees', 'EMP00004');
    const arjun = await idOf('employees', 'EMP00003');
    const res = await hr.put(`/api/employees/${arjun}/manager`, { managerId: vikram }); // Vikram already reports to Arjun
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CIRCULAR_REPORTING');
  });

  it('rejects an indirect cycle (A -> B -> C -> A)', async () => {
    const hr = await login(users.hrAdmin);
    const ananya = await idOf('employees', 'EMP00005');
    const arjun = await idOf('employees', 'EMP00003');
    const res = await hr.put(`/api/employees/${arjun}/manager`, { managerId: ananya });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'CIRCULAR_REPORTING', details: { managerChain: [ananya, await idOf('employees', 'EMP00004'), arjun] } });
  });

  it('accepts valid changes and rejects inactive managers', async () => {
    const hr = await login(users.hrAdmin);
    const sameer = await idOf('employees', 'EMP00008');
    expect((await hr.put(`/api/employees/${sameer}/manager`, { managerId: await idOf('employees', 'EMP00004') })).status).toBe(200);

    const isha = await idOf('employees', 'EMP00009');
    await pool.query(`UPDATE employees SET employment_status = 'INACTIVE' WHERE id = $1`, [isha]);
    const res = await hr.put(`/api/employees/${sameer}/manager`, { managerId: isha });
    expect(res.body.error.code).toBe('INACTIVE_MANAGER');
  });

  it('two simultaneous opposite changes cannot jointly create a cycle', async () => {
    const hr = await login(users.hrAdmin);
    const hr2 = await login(users.hrAdmin2);
    const rohan = await idOf('employees', 'EMP00006');
    const kavya = await idOf('employees', 'EMP00007'); // both report to Vikram

    for (let round = 0; round < 5; round++) {
      await pool.query('UPDATE employees SET manager_id = $1 WHERE id IN ($2, $3)', [await idOf('employees', 'EMP00004'), rohan, kavya]);
      const [a, b] = await Promise.all([
        hr.put(`/api/employees/${rohan}/manager`, { managerId: kavya }),
        hr2.put(`/api/employees/${kavya}/manager`, { managerId: rohan }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 422]);
      const { rows } = await pool.query('SELECT id, manager_id FROM employees WHERE id IN ($1, $2)', [rohan, kavya]);
      const pointsAtEachOther = rows.every((r) => r.manager_id === (r.id === rohan ? kavya : rohan));
      expect(pointsAtEachOther).toBe(false);
    }
  });
});

describe('reporting queries', () => {
  it('returns direct reports, the full tree of descendants and the reporting line', async () => {
    const arjun = await login(users.seniorManager);
    const arjunId = await idOf('employees', 'EMP00003');

    const direct = (await arjun.get(`/api/employees/${arjunId}/direct-reports`)).body.map((e: any) => e.employeeCode).sort();
    expect(direct).toEqual(['EMP00004', 'EMP00008', 'EMP00009']);

    const tree = (await arjun.get(`/api/employees/${arjunId}/reporting-tree`)).body;
    const vikram = tree.children.find((c: any) => c.employeeCode === 'EMP00004');
    expect(vikram.children.map((c: any) => c.employeeCode).sort()).toEqual(['EMP00005', 'EMP00006', 'EMP00007']);

    const ananya = await login(users.employee);
    const line = (await ananya.get(`/api/employees/${await idOf('employees', 'EMP00005')}/reporting-line`)).body;
    expect(line.map((e: any) => e.employeeCode)).toEqual(['EMP00005', 'EMP00004', 'EMP00003']);
  });

  it("enforces scope on hierarchy reads", async () => {
    const ananya = await login(users.employee);
    expect((await ananya.get(`/api/employees/${await idOf('employees', 'EMP00004')}/reporting-tree`)).status).toBe(403);
    const vikram = await login(users.manager);
    expect((await vikram.get(`/api/employees/${await idOf('employees', 'EMP00003')}/direct-reports`)).status).toBe(403);
  });

  it('org chart is role-scoped', async () => {
    const hrChart = (await (await login(users.hrAdmin)).get('/api/org/chart')).body;
    expect(hrChart.map((n: any) => n.employeeCode).sort()).toEqual(['EMP00001', 'EMP00003']); // two roots

    const mgrChart = (await (await login(users.manager)).get('/api/org/chart')).body;
    expect(mgrChart).toHaveLength(1);
    expect(mgrChart[0].employeeCode).toBe('EMP00004');

    const empChart = (await (await login(users.employee)).get('/api/org/chart')).body;
    expect(empChart[0].employeeCode).toBe('EMP00003');
    expect(empChart[0].children[0].children[0].employeeCode).toBe('EMP00005');
  });
});
