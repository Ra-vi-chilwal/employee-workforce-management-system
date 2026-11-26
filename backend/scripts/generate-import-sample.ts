/**
 * Generates the bulk-import sample files:
 *   samples/employee_import_template.csv      - header + 2 example rows
 *   samples/employee_import_sample_1200.csv   - 1,200 data rows with valid, invalid and duplicate records
 *
 *   npm run gen:import-sample
 *
 * Deterministic (seeded PRNG) so the expected counts never change. It references the seeded
 * departments, positions and employees (EMP00001-EMP00009), so run it against a seeded database.
 */
import fs from 'fs';
import path from 'path';
import { IMPORT_COLUMNS, TEMPLATE_CSV } from '../src/modules/imports/importFormat';

const FIRST = ['Aarav', 'Diya', 'Vihaan', 'Saanvi', 'Aditya', 'Meera', 'Kabir', 'Anika', 'Reyansh', 'Tara', 'Arnav', 'Ira', 'Dhruv', 'Myra', 'Kian', 'Zara'];
const LAST = ['Patel', 'Reddy', 'Singh', 'Das', 'Bose', 'Pillai', 'Kulkarni', 'Chopra', 'Malhotra', 'Bhat', 'Sethi', 'Ghosh'];
const DEPTS = ['ENG-PLT', 'ENG-APP', 'FIN', 'HR', 'ENG'];

function prng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export interface SampleStats {
  rows: number;
  /** rows deliberately broken in some way (expected FAILED) */
  invalid: number;
  /** rows that duplicate a seeded employee with the same id+email (expected SKIPPED) */
  skipped: number;
}

export function generateSample(totalRows = 1200): { csv: string; stats: SampleStats } {
  const rand = prng(42);
  const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
  const rows: string[][] = [];
  let invalid = 0;
  let skipped = 0;

  // Team leads: rows 600-619 in the file. Rows BEFORE them reference them (forward references),
  // which exercises the deferred-manager resolution.
  const leadCodes = Array.from({ length: 20 }, (_, i) => `IMP${String(600 + i).padStart(5, '0')}`);

  const special = totalRows - 12; // last 12 rows are hand-crafted edge cases
  for (let i = 1; i <= special; i++) {
    const code = `IMP${String(i).padStart(5, '0')}`;
    const first = pick(FIRST);
    const last = pick(LAST);
    const year = 2018 + Math.floor(rand() * 8);
    const month = String(1 + Math.floor(rand() * 12)).padStart(2, '0');
    const day = String(1 + Math.floor(rand() * 28)).padStart(2, '0');
    const isLead = i >= 600 && i < 620;
    const row: Record<string, string> = {
      employee_id: code,
      first_name: first,
      last_name: last,
      email: `${first}.${last}.${i}@example.com`.toLowerCase(),
      date_of_joining: `${year}-${month}-${day}`,
      department_code: isLead ? 'ENG' : pick(DEPTS),
      position_code: '',
      manager_employee_id: isLead ? 'EMP00003' : pick(leadCodes),
      employment_status: rand() < 0.05 && !isLead ? 'INACTIVE' : 'ACTIVE',
    };

    // Deterministic error injection (never on lead rows, so forward references stay resolvable).
    let broken = true;
    if (isLead) broken = false;
    else if (i % 50 === 0) row.email = `not-an-email-${i}`;
    else if (i % 73 === 0) row.date_of_joining = '2024-13-40';
    else if (i % 97 === 0) row.last_name = '';
    else if (i % 120 === 0) row.department_code = 'NO-SUCH-DEPT';
    else if (i % 151 === 0) row.position_code = 'NO-SUCH-POS';
    else if (i % 133 === 0) row.manager_employee_id = 'EMP99999';
    else if (i % 89 === 0) row.employee_id = `IMP${String(i - 1).padStart(5, '0')}`; // duplicate id within file
    else if (i % 111 === 0) row.email = rows[rows.length - 1][3]; // duplicate email within file
    else if (i % 211 === 0) row.employment_status = 'RETIRED';
    else broken = false;
    if (broken) invalid++;

    rows.push(IMPORT_COLUMNS.map((c) => row[c]));
  }

  const add = (r: Partial<Record<(typeof IMPORT_COLUMNS)[number], string>>, kind: 'valid' | 'invalid' | 'skipped') => {
    rows.push(IMPORT_COLUMNS.map((c) => r[c] ?? ''));
    if (kind === 'invalid') invalid++;
    if (kind === 'skipped') skipped++;
  };
  const base = { first_name: 'Edge', last_name: 'Case', date_of_joining: '2025-01-06', department_code: 'ENG-PLT', employment_status: 'ACTIVE' };
  // already exists with the same id + email -> SKIPPED (idempotent re-upload)
  add({ ...base, employee_id: 'EMP00005', first_name: 'Ananya', last_name: 'Iyer', email: 'ananya.iyer@ewms.local' }, 'skipped');
  // existing id with a different email -> FAILED
  add({ ...base, employee_id: 'EMP00006', email: 'someone.else@example.com' }, 'invalid');
  // existing email with a new id -> FAILED
  add({ ...base, employee_id: 'EDGE00001', email: 'kavya.nair@ewms.local' }, 'invalid');
  // circular reference inside the file -> both FAILED
  add({ ...base, employee_id: 'CYC00001', email: 'cyc1@example.com', manager_employee_id: 'CYC00002' }, 'invalid');
  add({ ...base, employee_id: 'CYC00002', email: 'cyc2@example.com', manager_employee_id: 'CYC00001' }, 'invalid');
  // self as manager -> FAILED
  add({ ...base, employee_id: 'EDGE00002', email: 'edge2@example.com', manager_employee_id: 'EDGE00002' }, 'invalid');
  // vacant position: first row gets it, second row fails (one active employee per position)
  add({ ...base, employee_id: 'EDGE00003', email: 'edge3@example.com', position_code: 'PLT-SWE-4', manager_employee_id: 'EMP00004' }, 'valid');
  add({ ...base, employee_id: 'EDGE00004', email: 'edge4@example.com', position_code: 'PLT-SWE-4' }, 'invalid');
  // occupied position -> FAILED
  add({ ...base, employee_id: 'EDGE00005', email: 'edge5@example.com', position_code: 'PLT-SWE-1' }, 'invalid');
  // INACTIVE with a position -> FAILED
  add({ ...base, employee_id: 'EDGE00006', email: 'edge6@example.com', position_code: 'APP-QA-1', employment_status: 'INACTIVE' }, 'invalid');
  // manager defined LATER in the file (forward reference) -> both imported
  add({ ...base, employee_id: 'EDGE00007', email: 'edge7@example.com', manager_employee_id: 'EDGE00008' }, 'valid');
  add({ ...base, employee_id: 'EDGE00008', email: 'edge8@example.com', manager_employee_id: 'EMP00004' }, 'valid');

  const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csv = [IMPORT_COLUMNS.join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n') + '\n';
  return { csv, stats: { rows: rows.length, invalid, skipped } };
}

if (require.main === module) {
  const dir = path.resolve(__dirname, '../samples');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'employee_import_template.csv'), TEMPLATE_CSV);
  const { csv, stats } = generateSample(1200);
  fs.writeFileSync(path.join(dir, 'employee_import_sample_1200.csv'), csv);
  console.log(`Wrote samples/employee_import_template.csv and samples/employee_import_sample_1200.csv`, stats);
}
