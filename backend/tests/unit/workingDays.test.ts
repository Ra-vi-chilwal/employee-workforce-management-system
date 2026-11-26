import { countWorkingDays } from '../../src/common/workingDays';

describe('countWorkingDays (Mon-Fri, inclusive)', () => {
  it.each([
    ['single weekday', '2027-03-01', '2027-03-01', 1], // Monday
    ['Mon-Fri', '2027-03-01', '2027-03-05', 5],
    ['weekend only', '2027-03-06', '2027-03-07', 0],
    ['Fri-Mon spans a weekend', '2027-03-05', '2027-03-08', 2],
    ['two full weeks', '2027-03-01', '2027-03-14', 10],
    ['across month end', '2027-02-26', '2027-03-02', 3],
    ['leap day', '2028-02-28', '2028-03-01', 3],
    ['end before start', '2027-03-05', '2027-03-01', 0],
  ])('%s', (_label, start, end, expected) => {
    expect(countWorkingDays(start, end)).toBe(expected);
  });

  it('matches a day-by-day count over a whole year', () => {
    let naive = 0;
    for (let d = new Date('2027-01-01T00:00:00Z'); d <= new Date('2027-12-31T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() % 6 !== 0) naive++;
    }
    expect(countWorkingDays('2027-01-01', '2027-12-31')).toBe(naive);
  });
});
