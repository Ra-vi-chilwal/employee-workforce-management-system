import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app';
import { pool } from '../../src/db/pool';
import { closePool, resetDatabase, SEED_PASSWORD, tokenFor, users } from '../helpers/testDb';

const app = createApp();

beforeAll(resetDatabase);
afterAll(closePool);

describe('POST /api/auth/login', () => {
  it.each([
    ['HR_ADMIN', users.hrAdmin],
    ['MANAGER', users.manager],
    ['EMPLOYEE', users.employee],
  ])('logs in the seeded %s user and returns a token with the role', async (role, email) => {
    const res = await request(app).post('/api/auth/login').send({ email, password: SEED_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email, role });
  });

  it('is case-insensitive on email', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: users.employee.toUpperCase(), password: SEED_PASSWORD });
    expect(res.status).toBe(200);
  });

  it('rejects a wrong password and an unknown email with the same 401', async () => {
    const wrongPw = await request(app).post('/api/auth/login').send({ email: users.employee, password: 'nope' });
    const unknown = await request(app).post('/api/auth/login').send({ email: 'ghost@ewms.local', password: 'nope' });

    for (const res of [wrongPw, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    }
  });

  it('returns 422 with field details for a malformed body', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'email' })]));
  });
});

describe('GET /api/auth/me', () => {
  it('returns the current user for a valid token', async () => {
    const token = await tokenFor(app, users.manager);
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: users.manager, role: 'MANAGER', employeeCode: 'EMP00004' });
  });

  it('rejects missing, malformed and forged tokens', async () => {
    const forged = jwt.sign({}, 'some-other-secret-that-is-long', { subject: '1' });

    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
  });
});

describe('deactivated employees', () => {
  it('cannot log in, and an already-issued token stops working immediately', async () => {
    const token = await tokenFor(app, users.employee2);
    await pool.query(`UPDATE employees SET employment_status = 'INACTIVE', deactivated_at = now() WHERE lower(email) = $1`, [users.employee2]);

    const login = await request(app).post('/api/auth/login').send({ email: users.employee2, password: SEED_PASSWORD });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('ACCOUNT_DEACTIVATED');

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
    expect(me.body.error.code).toBe('ACCOUNT_DEACTIVATED');
  });
});

describe('unknown routes', () => {
  it('return the standard error shape', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'ROUTE_NOT_FOUND', message: expect.any(String) } });
  });
});
