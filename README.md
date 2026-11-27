# Enterprise Workforce Management System

React (Vite, Ant Design, TanStack Query) · Node.js 20 (Express, TypeScript) · PostgreSQL (Neon or local)

## Run everything with one command

```bash
cp .env.example .env      # optional - see "Database" below
docker compose up --build
```

| What | URL |
|---|---|
| Web app | http://localhost:5173 |
| API | http://localhost:4000/api |
| API docs (Swagger, generated from code) | http://localhost:4000/api/docs |

On start the backend applies migrations and seeds demo data (both idempotent), then starts the API and the import worker pool.

**Database:** with no `.env` (or an empty `DATABASE_URL`), Compose starts its own PostgreSQL container. Setting `DATABASE_URL` (and `DATABASE_URL_DIRECT` for migrations) to a Neon connection string uses Neon instead.

## Logging in

1. Start the stack (see above) and wait for the backend to log that seeding is complete.
2. Open http://localhost:5173.
3. Sign in with any user from the table below. The password is the same for all of them:
   - `Password@123` if you started without a `.env` file (the Compose default);
   - otherwise the value of `SEED_USER_PASSWORD` in your `.env` (`change_me` if you copied `.env.example` unchanged).
4. To see all features, start with **priya.sharma@ewms.local** (HR Administrator). Sign in as a Manager or Employee to see what those roles can and cannot do.

## Seeded users

Every seeded user has the password set in `SEED_USER_PASSWORD` (see **Logging in** above).

| Role | Email | Notes |
|---|---|---|
| HR Administrator | priya.sharma@ewms.local | no manager |
| HR Administrator | neha.kapoor@ewms.local | reports to Priya |
| Manager | arjun.mehta@ewms.local | Head of Engineering, no manager |
| Manager | vikram.rao@ewms.local | reports to Arjun |
| Employee | ananya.iyer@ewms.local, rohan.gupta@ewms.local, kavya.nair@ewms.local | report to Vikram (indirect reports of Arjun) |
| Employee | sameer.khan@ewms.local, isha.verma@ewms.local | report to Arjun |

## Local development (without Docker)

Requires Node.js 20+ and a PostgreSQL database.

```bash
cd backend
npm install
npm run db:migrate          # applies migrations/*.sql
npm run db:seed             # demo org, users, leave types, workflow
npm run dev                 # http://localhost:4000

cd ../frontend
npm install
npm run dev                 # http://localhost:5173
```

## Tests

Backend tests are integration tests against a real PostgreSQL. They **truncate tables**, so they refuse to run unless `TEST_DATABASE_URL` points at a separate database:

```bash
docker run -d --name ewms-test-db -e POSTGRES_USER=ewms -e POSTGRES_PASSWORD=ewms_test -e POSTGRES_DB=ewms_test -p 5544:5432 postgres:17-alpine
# .env: TEST_DATABASE_URL=postgres://ewms:ewms_test@localhost:5544/ewms_test
cd backend && npm test
cd frontend && npm test
```

## Bulk import files

- Template: `backend/samples/employee_import_template.csv` (also downloadable in the app)
- 1,200-row sample with valid, invalid and duplicate rows: `backend/samples/employee_import_sample_1200.csv`
- Regenerate both: `cd backend && npm run gen:import-sample`

## Project layout

```
backend/
  migrations/        SQL migrations (applied by src/db/migrator.ts)
  seeds/             idempotent demo data
  scripts/           migrate, sample-file generator
  src/
    common/          errors, ApiRouter (auth + validation + OpenAPI per route), access scoping, audit
    middleware/      authentication, validation, central error handler
    modules/         auth, employees, departments, positions, hierarchy, leave, workflows, imports
    jobs/            bounded import worker pool
  tests/             unit + integration (RBAC, cycles, concurrency, workflow, import)
frontend/src/
  api/ auth/ components/ features/ routes/ types/ utils/
```
