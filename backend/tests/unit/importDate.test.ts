import { normalizeImportDate, validateRow } from '../../src/modules/imports/importFormat';

describe('normalizeImportDate', () => {
  it.each([
    ['2025-01-06', '2025-01-06'],
    ['2025/1/6', '2025-01-06'],
    ['06-01-2025', '2025-01-06'], // Excel re-save, DD-MM-YYYY regional format
    ['06/01/2025', '2025-01-06'],
    ['6/1/2025', '2025-01-06'],
    ['06.01.2025', '2025-01-06'],
    ['29-02-2024', '2024-02-29'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeImportDate(input)).toBe(expected);
  });

  it.each(['2025-02-30', '31-04-2025', '29-02-2025', '2024-13-40', '13/13/2025', '2025-1', 'Jan 6 2025', '45678', ''])(
    'rejects %s',
    (input) => {
      expect(normalizeImportDate(input)).toBeNull();
    },
  );
});

describe('validateRow date_of_joining', () => {
  const base = {
    employee_id: 'EMP1', first_name: 'A', last_name: 'B', email: 'a@example.com',
    department_code: 'ENG', employment_status: 'ACTIVE',
  };

  it('stores an Excel-style DD-MM-YYYY date as YYYY-MM-DD', () => {
    const { value, errors } = validateRow({ ...base, date_of_joining: '06-01-2025' });
    expect(errors).toEqual([]);
    expect(value?.dateOfJoining).toBe('2025-01-06');
  });

  it('explains the accepted formats on an invalid date', () => {
    const { errors } = validateRow({ ...base, date_of_joining: '31-02-2025' });
    expect(errors[0]).toMatch(/not a valid date - use YYYY-MM-DD .* or DD-MM-YYYY/);
  });
});
