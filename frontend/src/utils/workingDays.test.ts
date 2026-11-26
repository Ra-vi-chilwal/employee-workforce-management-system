import { describe, expect, it } from 'vitest';
import { countWorkingDays } from './workingDays';

describe('countWorkingDays (client preview)', () => {
  it('counts Monday to Friday inclusively', () => {
    expect(countWorkingDays('2027-03-01', '2027-03-07')).toBe(5);
    expect(countWorkingDays('2027-03-06', '2027-03-07')).toBe(0);
    expect(countWorkingDays('2027-03-05', '2027-03-01')).toBe(0);
  });
});
