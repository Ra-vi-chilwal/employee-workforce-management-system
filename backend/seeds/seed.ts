/**
 * Idempotent seed: safe to run on every container start. Existing rows (matched by business key)
 * are left untouched, so it never overwrites data changed through the app.
 *
 * Org chart (reporting hierarchy):
 *
 *   Priya Sharma  (HR_ADMIN, no manager)
 *   └── Neha Kapoor (HR_ADMIN)
 *
 *   Arjun Mehta   (MANAGER, Head of Engineering, no manager)
 *   ├── Vikram Rao (MANAGER, Platform)        <- manager reporting to a manager
 *   │   ├── Ananya Iyer   (EMPLOYEE)          <- indirect reports of Arjun
 *   │   ├── Rohan Gupta   (EMPLOYEE)
 *   │   └── Kavya Nair    (EMPLOYEE)
 *   ├── Sameer Khan  (EMPLOYEE, Applications)
 *   └── Isha Verma   (EMPLOYEE, Applications)
 */
import path from 'path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const departments = [
  { code: 'CORP', name: 'Corporate', parent: null },
  { code: 'HR', name: 'Human Resources', parent: 'CORP' },
  { code: 'ENG', name: 'Engineering', parent: 'CORP' },
  { code: 'ENG-PLT', name: 'Platform Engineering', parent: 'ENG' },
  { code: 'ENG-APP', name: 'Application Engineering', parent: 'ENG' },
  { code: 'FIN', name: 'Finance', parent: 'CORP' },
];

const positions = [
  { code: 'HR-HEAD', title: 'Head of HR', dept: 'HR', reportsTo: null },
  { code: 'HR-BP-1', title: 'HR Business Partner', dept: 'HR', reportsTo: 'HR-HEAD' },
  { code: 'ENG-HEAD', title: 'Head of Engineering', dept: 'ENG', reportsTo: null },
  { code: 'PLT-MGR', title: 'Platform Engineering Manager', dept: 'ENG-PLT', reportsTo: 'ENG-HEAD' },
  { code: 'PLT-SWE-1', title: 'Software Engineer', dept: 'ENG-PLT', reportsTo: 'PLT-MGR' },
  { code: 'PLT-SWE-2', title: 'Software Engineer', dept: 'ENG-PLT', reportsTo: 'PLT-MGR' },
  { code: 'PLT-SWE-3', title: 'Senior Software Engineer', dept: 'ENG-PLT', reportsTo: 'PLT-MGR' },
  { code: 'PLT-SWE-4', title: 'Software Engineer', dept: 'ENG-PLT', reportsTo: 'PLT-MGR' }, // vacant
  { code: 'APP-SWE-1', title: 'Frontend Engineer', dept: 'ENG-APP', reportsTo: 'ENG-HEAD' },
  { code: 'APP-SWE-2', title: 'Backend Engineer', dept: 'ENG-APP', reportsTo: 'ENG-HEAD' },
  { code: 'APP-QA-1', title: 'QA Engineer', dept: 'ENG-APP', reportsTo: 'ENG-HEAD' }, // vacant
  { code: 'FIN-ANL-1', title: 'Financial Analyst', dept: 'FIN', reportsTo: null }, // vacant
];

type SeedEmployee = {
  code: string; first: string; last: string; role: 'HR_ADMIN' | 'MANAGER' | 'EMPLOYEE';
  dept: string; position: string; manager: string | null; joined: string; phone: string; address: string;
};

const employees: SeedEmployee[] = [
  { code: 'EMP00001', first: 'Priya', last: 'Sharma', role: 'HR_ADMIN', dept: 'HR', position: 'HR-HEAD', manager: null, joined: '2019-04-01', phone: '+91-9800000001', address: '12 MG Road, Bengaluru' },
  { code: 'EMP00002', first: 'Neha', last: 'Kapoor', role: 'HR_ADMIN', dept: 'HR', position: 'HR-BP-1', manager: 'EMP00001', joined: '2021-06-14', phone: '+91-9800000002', address: '8 Park Street, Kolkata' },
  { code: 'EMP00003', first: 'Arjun', last: 'Mehta', role: 'MANAGER', dept: 'ENG', position: 'ENG-HEAD', manager: null, joined: '2018-01-15', phone: '+91-9800000003', address: '44 Linking Road, Mumbai' },
  { code: 'EMP00004', first: 'Vikram', last: 'Rao', role: 'MANAGER', dept: 'ENG-PLT', position: 'PLT-MGR', manager: 'EMP00003', joined: '2020-03-02', phone: '+91-9800000004', address: '3 Banjara Hills, Hyderabad' },
  { code: 'EMP00005', first: 'Ananya', last: 'Iyer', role: 'EMPLOYEE', dept: 'ENG-PLT', position: 'PLT-SWE-1', manager: 'EMP00004', joined: '2022-07-11', phone: '+91-9800000005', address: '21 Anna Salai, Chennai' },
  { code: 'EMP00006', first: 'Rohan', last: 'Gupta', role: 'EMPLOYEE', dept: 'ENG-PLT', position: 'PLT-SWE-2', manager: 'EMP00004', joined: '2023-01-09', phone: '+91-9800000006', address: '7 Civil Lines, Delhi' },
  { code: 'EMP00007', first: 'Kavya', last: 'Nair', role: 'EMPLOYEE', dept: 'ENG-PLT', position: 'PLT-SWE-3', manager: 'EMP00004', joined: '2021-11-22', phone: '+91-9800000007', address: '15 Marine Drive, Kochi' },
  { code: 'EMP00008', first: 'Sameer', last: 'Khan', role: 'EMPLOYEE', dept: 'ENG-APP', position: 'APP-SWE-1', manager: 'EMP00003', joined: '2022-02-28', phone: '+91-9800000008', address: '9 FC Road, Pune' },
  { code: 'EMP00009', first: 'Isha', last: 'Verma', role: 'EMPLOYEE', dept: 'ENG-APP', position: 'APP-SWE-2', manager: 'EMP00003', joined: '2024-05-06', phone: '+91-9800000009', address: '5 Hazratganj, Lucknow' },
];

const leaveTypes = [
  { code: 'CASUAL', name: 'Casual Leave', allocation: 12 },
  { code: 'SICK', name: 'Sick Leave', allocation: 10 },
  { code: 'EARNED', name: 'Earned Leave', allocation: 15 },
];

const emailOf = (e: SeedEmployee) => `${e.first}.${e.last}@ewms.local`.toLowerCase();

export const SEED_EMAILS: Record<string, string> = Object.fromEntries(employees.map((e) => [e.code, emailOf(e)]));

export async function runSeed(
  databaseUrl = process.env.DATABASE_URL,
  password = process.env.SEED_USER_PASSWORD,
  quiet = false,
) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  if (!password) throw new Error('SEED_USER_PASSWORD is not set');

  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  const id = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0]?.id as string | undefined;

  try {
    await db.query('BEGIN');

    await db.query(
      `INSERT INTO roles (code, name) VALUES ('HR_ADMIN','HR Administrator'), ('MANAGER','Manager'), ('EMPLOYEE','Employee')
       ON CONFLICT (code) DO NOTHING`,
    );

    // Departments (parents listed before children)
    for (const d of departments) {
      const parentId = d.parent ? await id('SELECT id FROM departments WHERE upper(code) = upper($1)', [d.parent]) : null;
      await db.query(
        `INSERT INTO departments (code, name, parent_id) VALUES ($1, $2, $3) ON CONFLICT ((upper(code))) DO NOTHING`,
        [d.code, d.name, parentId],
      );
    }

    // Positions (reporting positions listed before the positions that report to them)
    for (const p of positions) {
      const deptId = await id('SELECT id FROM departments WHERE upper(code) = upper($1)', [p.dept]);
      const reportsTo = p.reportsTo ? await id('SELECT id FROM positions WHERE upper(code) = upper($1)', [p.reportsTo]) : null;
      await db.query(
        `INSERT INTO positions (code, title, department_id, reports_to_position_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT ((upper(code))) DO NOTHING`,
        [p.code, p.title, deptId, reportsTo],
      );
    }

    // Employees (managers listed before their reports), users and position assignments
    const hash = await bcrypt.hash(password, 10);
    for (const e of employees) {
      const deptId = await id('SELECT id FROM departments WHERE upper(code) = upper($1)', [e.dept]);
      const managerId = e.manager ? await id('SELECT id FROM employees WHERE upper(employee_code) = upper($1)', [e.manager]) : null;
      await db.query(
        `INSERT INTO employees (employee_code, first_name, last_name, email, date_of_joining, department_id, manager_id,
                                phone, home_address, date_of_birth, personal_email, emergency_contact_name, emergency_contact_phone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '1990-01-01', $10, 'Emergency Contact', '+91-9999999999')
         ON CONFLICT ((upper(employee_code))) DO NOTHING`,
        [e.code, e.first, e.last, emailOf(e), e.joined, deptId, managerId, e.phone, e.address, `${e.first.toLowerCase()}@personal.example`],
      );
      const empId = await id('SELECT id FROM employees WHERE upper(employee_code) = upper($1)', [e.code]);

      await db.query(
        `INSERT INTO users (employee_id, role_code, password_hash) VALUES ($1, $2, $3) ON CONFLICT (employee_id) DO NOTHING`,
        [empId, e.role, hash],
      );

      // Assign the position only if neither the employee nor the position has an active assignment.
      await db.query(
        `INSERT INTO employee_position_assignments (employee_id, position_id, start_date)
         SELECT $1, p.id, $3::date FROM positions p
          WHERE upper(p.code) = upper($2)
            AND NOT EXISTS (SELECT 1 FROM employee_position_assignments a WHERE a.end_date IS NULL AND (a.employee_id = $1 OR a.position_id = p.id))`,
        [empId, e.position, e.joined],
      );
    }

    // Leave types and balances for the current and next year
    for (const t of leaveTypes) {
      await db.query(
        `INSERT INTO leave_types (code, name, annual_allocation) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING`,
        [t.code, t.name, t.allocation],
      );
    }
    await db.query(
      `INSERT INTO leave_balances (employee_id, leave_type_id, year, allocated)
       SELECT e.id, t.id, y.year, t.annual_allocation
         FROM employees e
         CROSS JOIN leave_types t
         CROSS JOIN (VALUES (extract(year FROM now())::int), (extract(year FROM now())::int + 1)) AS y(year)
        WHERE t.is_active
       ON CONFLICT DO NOTHING`,
    );

    // Default leave approval workflow: reporting manager, then any HR Administrator.
    const existing = await id(`SELECT id FROM approval_workflows WHERE code = 'LEAVE' LIMIT 1`, []);
    if (!existing) {
      const wfId = await id(
        `INSERT INTO approval_workflows (code, name, version, is_active) VALUES ('LEAVE', 'Leave approval', 1, true) RETURNING id`,
        [],
      );
      await db.query(
        `INSERT INTO approval_workflow_steps (workflow_id, step_order, name, approver_type, approver_role) VALUES
           ($1, 1, 'Manager approval', 'REPORTING_MANAGER', NULL),
           ($1, 2, 'HR approval', 'ROLE', 'HR_ADMIN')`,
        [wfId],
      );
    }

    await db.query('COMMIT');

    if (!quiet) {
      console.log('Seed complete. Users (password = SEED_USER_PASSWORD):');
      for (const e of employees) console.log(`  ${e.role.padEnd(9)} ${emailOf(e)}`);
    }
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  runSeed().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
