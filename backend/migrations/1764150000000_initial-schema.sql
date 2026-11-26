-- Up Migration

-- Extensions --------------------------------------------------------------
-- btree_gist: lets an EXCLUDE constraint combine "=" on employee_id with "&&" on date ranges
--             (database-level guarantee against overlapping leave requests).
-- pg_trgm:    fast ILIKE '%term%' search on employee name / email / code.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Roles & users ------------------------------------------------------------
CREATE TABLE roles (
  code        varchar(30) PRIMARY KEY,
  name        varchar(100) NOT NULL
);

-- Departments --------------------------------------------------------------
CREATE TABLE departments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        varchar(30)  NOT NULL,
  name        varchar(150) NOT NULL,
  parent_id   bigint REFERENCES departments(id),
  is_active   boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT departments_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX departments_code_uq ON departments (upper(code));
CREATE INDEX departments_parent_idx ON departments (parent_id);

-- Positions ----------------------------------------------------------------
CREATE TABLE positions (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                    varchar(30)  NOT NULL,
  title                   varchar(150) NOT NULL,
  department_id           bigint NOT NULL REFERENCES departments(id),
  reports_to_position_id  bigint REFERENCES positions(id),
  is_active               boolean NOT NULL DEFAULT true,
  version                 integer NOT NULL DEFAULT 1,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT positions_not_own_parent CHECK (reports_to_position_id IS NULL OR reports_to_position_id <> id)
);
CREATE UNIQUE INDEX positions_code_uq ON positions (upper(code));
CREATE INDEX positions_department_idx ON positions (department_id);

-- Employees ----------------------------------------------------------------
CREATE TABLE employees (
  id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_code            varchar(30)  NOT NULL,          -- business key, e.g. EMP00123
  first_name               varchar(100) NOT NULL,
  last_name                varchar(100) NOT NULL,
  email                    varchar(254) NOT NULL,
  date_of_joining          date NOT NULL,
  department_id            bigint NOT NULL REFERENCES departments(id),
  manager_id               bigint REFERENCES employees(id),
  employment_status        varchar(10) NOT NULL DEFAULT 'ACTIVE',
  -- self-service fields
  phone                    varchar(30),
  -- restricted personal fields (never returned to Managers)
  home_address             varchar(500),
  date_of_birth            date,
  personal_email           varchar(254),
  emergency_contact_name   varchar(150),
  emergency_contact_phone  varchar(30),
  deactivated_at           timestamptz,
  import_job_id            uuid,                             -- set when created by a bulk import
  version                  integer NOT NULL DEFAULT 1,       -- optimistic locking
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employees_status_chk CHECK (employment_status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT employees_not_own_manager CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE UNIQUE INDEX employees_code_uq  ON employees (upper(employee_code));
CREATE UNIQUE INDEX employees_email_uq ON employees (lower(email));
CREATE INDEX employees_manager_idx     ON employees (manager_id);
CREATE INDEX employees_department_idx  ON employees (department_id, employment_status);
CREATE INDEX employees_status_idx      ON employees (employment_status);
CREATE INDEX employees_search_trgm_idx ON employees
  USING gin ((first_name || ' ' || last_name || ' ' || email || ' ' || employee_code) gin_trgm_ops);

CREATE TABLE users (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id    bigint NOT NULL UNIQUE REFERENCES employees(id),
  role_code      varchar(30) NOT NULL REFERENCES roles(code),
  password_hash  varchar(100) NOT NULL,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_role_idx ON users (role_code);

-- Employee <-> position assignment history -----------------------------------
-- Rows are never overwritten: ending an assignment only sets end_date.
-- "Active" = end_date IS NULL. The two partial unique indexes are the source of truth for
-- "one active employee per position" and "one active position per employee", so the rule
-- holds even if two transactions race past application-level checks.
CREATE TABLE employee_position_assignments (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id  bigint NOT NULL REFERENCES employees(id),
  position_id  bigint NOT NULL REFERENCES positions(id),
  start_date   date NOT NULL,
  end_date     date,
  assigned_by  bigint REFERENCES employees(id),
  ended_by     bigint REFERENCES employees(id),
  end_reason   varchar(200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT epa_dates_chk CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE UNIQUE INDEX epa_one_active_per_position ON employee_position_assignments (position_id) WHERE end_date IS NULL;
CREATE UNIQUE INDEX epa_one_active_per_employee ON employee_position_assignments (employee_id) WHERE end_date IS NULL;
CREATE INDEX epa_employee_history_idx ON employee_position_assignments (employee_id, start_date DESC);
CREATE INDEX epa_position_history_idx ON employee_position_assignments (position_id, start_date DESC);

-- Leave types & balances -------------------------------------------------------
CREATE TABLE leave_types (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code              varchar(20)  NOT NULL UNIQUE,
  name              varchar(100) NOT NULL,
  annual_allocation integer NOT NULL CHECK (annual_allocation >= 0),
  is_active         boolean NOT NULL DEFAULT true
);

-- pending = days held by requests still in the workflow; used = days of approved requests.
-- The CHECK makes over-booking impossible even if two submissions race.
CREATE TABLE leave_balances (
  employee_id    bigint  NOT NULL REFERENCES employees(id),
  leave_type_id  bigint  NOT NULL REFERENCES leave_types(id),
  year           integer NOT NULL,
  allocated      integer NOT NULL CHECK (allocated >= 0),
  used           integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  pending        integer NOT NULL DEFAULT 0 CHECK (pending >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, leave_type_id, year),
  CONSTRAINT leave_balances_not_exceeded CHECK (used + pending <= allocated)
);

-- Approval workflow configuration (versioned) ---------------------------------
-- Editing a workflow creates a new version; exactly one version per code is active.
-- In-flight requests keep pointing at (and have a snapshot of) the version they started with.
CREATE TABLE approval_workflows (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        varchar(30)  NOT NULL,          -- e.g. LEAVE
  name        varchar(150) NOT NULL,
  version     integer NOT NULL,
  is_active   boolean NOT NULL DEFAULT false,
  created_by  bigint REFERENCES employees(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version)
);
CREATE UNIQUE INDEX approval_workflows_one_active ON approval_workflows (code) WHERE is_active;

CREATE TABLE approval_workflow_steps (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workflow_id     bigint NOT NULL REFERENCES approval_workflows(id) ON DELETE CASCADE,
  step_order      integer NOT NULL CHECK (step_order > 0),
  name            varchar(100) NOT NULL,
  approver_type   varchar(20) NOT NULL,       -- REPORTING_MANAGER | ROLE
  approver_role   varchar(30) REFERENCES roles(code),
  min_leave_days  integer CHECK (min_leave_days IS NULL OR min_leave_days > 0),  -- conditional step
  UNIQUE (workflow_id, step_order),
  CONSTRAINT aws_type_chk CHECK (approver_type IN ('REPORTING_MANAGER', 'ROLE')),
  CONSTRAINT aws_role_required CHECK (approver_type <> 'ROLE' OR approver_role IS NOT NULL)
);

-- Leave requests -----------------------------------------------------------------
CREATE TABLE leave_requests (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id         bigint NOT NULL REFERENCES employees(id),
  leave_type_id       bigint NOT NULL REFERENCES leave_types(id),
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  working_days        integer NOT NULL CHECK (working_days > 0),
  reason              varchar(1000) NOT NULL,
  status              varchar(12) NOT NULL DEFAULT 'PENDING',
  workflow_id         bigint NOT NULL REFERENCES approval_workflows(id),
  current_step_order  integer,                -- NULL once the request is final
  version             integer NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  decided_at          timestamptz,
  CONSTRAINT leave_requests_dates_chk  CHECK (end_date >= start_date),
  CONSTRAINT leave_requests_status_chk CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  -- No two live (pending/approved) requests of the same employee may overlap.
  CONSTRAINT leave_requests_no_overlap EXCLUDE USING gist (
    employee_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  ) WHERE (status IN ('PENDING', 'APPROVED'))
);
CREATE INDEX leave_requests_employee_idx ON leave_requests (employee_id, created_at DESC);
CREATE INDEX leave_requests_status_idx   ON leave_requests (status, created_at DESC);

-- Per-request snapshot of the workflow steps (the "instance" of the workflow).
CREATE TABLE leave_request_steps (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  leave_request_id      bigint NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  step_order            integer NOT NULL,
  name                  varchar(100) NOT NULL,
  approver_type         varchar(20) NOT NULL,
  approver_role         varchar(30) REFERENCES roles(code),
  assigned_employee_id  bigint REFERENCES employees(id),   -- set for REPORTING_MANAGER steps
  status                varchar(10) NOT NULL,               -- WAITING | PENDING | APPROVED | REJECTED | SKIPPED | CANCELLED
  acted_by              bigint REFERENCES employees(id),
  acted_at              timestamptz,
  comment               varchar(1000),
  UNIQUE (leave_request_id, step_order),
  CONSTRAINT lrs_status_chk CHECK (status IN ('WAITING', 'PENDING', 'APPROVED', 'REJECTED', 'SKIPPED', 'CANCELLED'))
);
CREATE INDEX lrs_assignee_inbox_idx ON leave_request_steps (assigned_employee_id) WHERE status = 'PENDING';
CREATE INDEX lrs_role_inbox_idx     ON leave_request_steps (approver_role)        WHERE status = 'PENDING';

-- Append-only audit trail of everything that happened to a request.
CREATE TABLE approval_history (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  leave_request_id  bigint NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  step_order        integer,
  actor_id          bigint REFERENCES employees(id),     -- NULL for system actions
  action            varchar(12) NOT NULL,
  from_status       varchar(12),
  to_status         varchar(12),
  comment           varchar(1000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ah_action_chk CHECK (action IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'SKIPPED', 'REASSIGNED'))
);
CREATE INDEX approval_history_request_idx ON approval_history (leave_request_id, created_at);

-- Bulk import ---------------------------------------------------------------------
CREATE TABLE import_jobs (
  id              uuid PRIMARY KEY,
  original_name   varchar(255) NOT NULL,
  stored_path     varchar(500) NOT NULL,
  file_type       varchar(10)  NOT NULL,
  status          varchar(25)  NOT NULL DEFAULT 'QUEUED',
  total_rows      integer NOT NULL DEFAULT 0,
  processed_rows  integer NOT NULL DEFAULT 0,
  success_rows    integer NOT NULL DEFAULT 0,
  failed_rows     integer NOT NULL DEFAULT 0,
  skipped_rows    integer NOT NULL DEFAULT 0,
  error_message   varchar(1000),
  created_by      bigint NOT NULL REFERENCES employees(id),
  worker_id       varchar(100),
  heartbeat_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  CONSTRAINT import_jobs_status_chk CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED')),
  CONSTRAINT import_jobs_type_chk   CHECK (file_type IN ('csv', 'xlsx'))
);
CREATE INDEX import_jobs_queue_idx   ON import_jobs (created_at) WHERE status = 'QUEUED';
CREATE INDEX import_jobs_created_idx ON import_jobs (created_at DESC);

ALTER TABLE employees
  ADD CONSTRAINT employees_import_job_fk FOREIGN KEY (import_job_id) REFERENCES import_jobs(id);

-- One row per rejected (or skipped) input row, with the original data for the failed-row report.
CREATE TABLE import_row_results (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id      uuid NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number  integer NOT NULL,
  outcome     varchar(10) NOT NULL,
  raw_data    jsonb NOT NULL,
  errors      text NOT NULL,
  CONSTRAINT irr_outcome_chk CHECK (outcome IN ('FAILED', 'SKIPPED'))
);
CREATE INDEX import_row_results_job_idx ON import_row_results (job_id, row_number);

-- Rows whose manager_employee_id points at another row of the same file that hasn't been
-- imported yet. Parked here (not in memory) and retried in rounds after the first pass.
CREATE TABLE import_deferred_rows (
  job_id      uuid NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number  integer NOT NULL,
  raw_data    jsonb NOT NULL,
  PRIMARY KEY (job_id, row_number)
);

-- Employee master-data audit trail (nice-to-have) -----------------------------------
CREATE TABLE employee_audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id  bigint NOT NULL REFERENCES employees(id),
  actor_id     bigint REFERENCES employees(id),
  action       varchar(30) NOT NULL,
  changes      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employee_audit_log_employee_idx ON employee_audit_log (employee_id, created_at DESC);

-- Down Migration
DROP TABLE IF EXISTS employee_audit_log;
DROP TABLE IF EXISTS import_deferred_rows;
DROP TABLE IF EXISTS import_row_results;
ALTER TABLE IF EXISTS employees DROP CONSTRAINT IF EXISTS employees_import_job_fk;
DROP TABLE IF EXISTS import_jobs;
DROP TABLE IF EXISTS approval_history;
DROP TABLE IF EXISTS leave_request_steps;
DROP TABLE IF EXISTS leave_requests;
DROP TABLE IF EXISTS approval_workflow_steps;
DROP TABLE IF EXISTS approval_workflows;
DROP TABLE IF EXISTS leave_balances;
DROP TABLE IF EXISTS leave_types;
DROP TABLE IF EXISTS employee_position_assignments;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS employees;
DROP TABLE IF EXISTS positions;
DROP TABLE IF EXISTS departments;
DROP TABLE IF EXISTS roles;
