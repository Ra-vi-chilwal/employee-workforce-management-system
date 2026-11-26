import { pool } from '../../src/db/pool';
import { idOf, insertEmployees, login } from '../helpers/api';
import { closePool, resetDatabase, users } from '../helpers/testDb';

beforeEach(resetDatabase);
afterAll(closePool);

async function activeAssignments(positionId: number) {
  const { rows } = await pool.query('SELECT employee_id FROM employee_position_assignments WHERE position_id = $1 AND end_date IS NULL', [positionId]);
  return rows;
}

describe('concurrent position assignment', () => {
  it('lets exactly one of 10 simultaneous assignments to the same vacant position succeed', async () => {
    const hr = await login(users.hrAdmin);
    const hr2 = await login(users.hrAdmin2);
    const positionId = await idOf('positions', 'PLT-SWE-4'); // vacant
    const candidates = await insertEmployees(10, 'RACE');

    const responses = await Promise.all(
      candidates.map((employeeId, i) =>
        (i % 2 ? hr : hr2).post(`/api/positions/${positionId}/assignments`, { employeeId, startDate: '2027-01-04' })),
    );

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
    for (const r of responses.filter((x) => x.status === 409)) expect(r.body.error.code).toBe('POSITION_OCCUPIED');

    const active = await activeAssignments(positionId);
    expect(active).toHaveLength(1);
    expect(active[0].employee_id).toBe(responses.find((r) => r.status === 201)!.body.employee.id);
  });

  it('the database itself refuses a second active assignment (partial unique index)', async () => {
    const positionId = await idOf('positions', 'PLT-SWE-1'); // held by Ananya
    const [other] = await insertEmployees(1, 'DBX');
    await expect(
      pool.query('INSERT INTO employee_position_assignments (employee_id, position_id, start_date) VALUES ($1, $2, $3)', [other, positionId, '2027-01-01']),
    ).rejects.toMatchObject({ code: '23505', constraint: 'epa_one_active_per_position' });
  });

  it('one employee assigned to two positions at once never ends up holding both', async () => {
    const hr = await login(users.hrAdmin);
    const [employeeId] = await insertEmployees(1, 'DUAL');
    const p1 = await idOf('positions', 'PLT-SWE-4');
    const p2 = await idOf('positions', 'APP-QA-1');

    await Promise.all([
      hr.post(`/api/positions/${p1}/assignments`, { employeeId, startDate: '2027-01-04' }),
      hr.post(`/api/positions/${p2}/assignments`, { employeeId, startDate: '2027-01-05' }),
    ]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM employee_position_assignments WHERE employee_id = $1 AND end_date IS NULL', [employeeId]);
    expect(rows[0].n).toBe(1);
  });
});

describe('assignment rules and history', () => {
  it('reassigning ends the previous assignment in the same transaction and keeps history', async () => {
    const hr = await login(users.hrAdmin);
    const ananya = await idOf('employees', 'EMP00005');
    const oldPos = await idOf('positions', 'PLT-SWE-1');
    const newPos = await idOf('positions', 'PLT-SWE-4');

    const res = await hr.post(`/api/positions/${newPos}/assignments`, { employeeId: ananya, startDate: '2027-02-01' });
    expect(res.status).toBe(201);

    const history = (await hr.get(`/api/employees/${ananya}/positions`)).body;
    expect(history.map((h: any) => [h.position.code, h.endDate])).toEqual([['PLT-SWE-4', null], ['PLT-SWE-1', '2027-01-31']]);
    expect(await activeAssignments(oldPos)).toHaveLength(0);

    const vacant = (await hr.get('/api/positions?vacant=true&pageSize=100')).body.items.map((p: any) => p.code);
    expect(vacant).toContain('PLT-SWE-1');
    expect(vacant).not.toContain('PLT-SWE-4');
  });

  it('rejects occupied positions, inactive employees and inactive positions', async () => {
    const hr = await login(users.hrAdmin);
    const occupied = await hr.post(`/api/positions/${await idOf('positions', 'PLT-SWE-2')}/assignments`, { employeeId: await idOf('employees', 'EMP00005'), startDate: '2027-02-01' });
    expect(occupied.status).toBe(409);

    const [inactive] = await insertEmployees(1, 'INACT');
    await pool.query(`UPDATE employees SET employment_status = 'INACTIVE' WHERE id = $1`, [inactive]);
    const res = await hr.post(`/api/positions/${await idOf('positions', 'PLT-SWE-4')}/assignments`, { employeeId: inactive, startDate: '2027-02-01' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('EMPLOYEE_INACTIVE');

    const deactivateOccupied = await hr.patch(`/api/positions/${await idOf('positions', 'PLT-SWE-1')}`, { isActive: false });
    expect(deactivateOccupied.body.error.code).toBe('POSITION_OCCUPIED');
  });

  it('ends an assignment exactly once', async () => {
    const hr = await login(users.hrAdmin);
    const history = (await hr.get(`/api/employees/${await idOf('employees', 'EMP00006')}/positions`)).body;
    const id = history[0].id;
    expect((await hr.post(`/api/assignments/${id}/end`, { endDate: '2027-03-31' })).status).toBe(200);
    expect((await hr.post(`/api/assignments/${id}/end`, { endDate: '2027-03-31' })).status).toBe(409);
  });
});
