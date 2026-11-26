import { planSteps } from '../../src/modules/leave/leave.service';

const MANAGER = { step_order: 1, name: 'Manager approval', approver_type: 'REPORTING_MANAGER', approver_role: null, min_leave_days: null };
const HR = { step_order: 2, name: 'HR approval', approver_type: 'ROLE', approver_role: 'HR_ADMIN', min_leave_days: null };

describe('planSteps (workflow instantiation)', () => {
  it('assigns the manager step to the direct manager and makes it the first pending step', () => {
    const steps = planSteps([MANAGER, HR], 3, 42);
    expect(steps.map((s) => [s.status, s.assignedEmployeeId])).toEqual([['PENDING', 42], ['WAITING', null]]);
  });

  it('skips the manager step when there is no manager but a later step still applies', () => {
    const steps = planSteps([MANAGER, HR], 3, null);
    expect(steps.map((s) => s.status)).toEqual(['SKIPPED', 'PENDING']);
  });

  it('routes the manager step to HR when there is no manager and no later step', () => {
    const [step] = planSteps([MANAGER], 3, null);
    expect(step).toMatchObject({ status: 'PENDING', approverType: 'ROLE', approverRole: 'HR_ADMIN' });
  });

  it('skips conditional steps below their minimum number of days', () => {
    const conditionalHr = { ...HR, min_leave_days: 6 };
    expect(planSteps([MANAGER, conditionalHr], 5, 42).map((s) => s.status)).toEqual(['PENDING', 'SKIPPED']);
    expect(planSteps([MANAGER, conditionalHr], 6, 42).map((s) => s.status)).toEqual(['PENDING', 'WAITING']);
  });

  it('routes to HR when the only remaining step was skipped by its condition and there is no manager', () => {
    const conditionalHr = { ...HR, min_leave_days: 6 };
    const steps = planSteps([MANAGER, conditionalHr], 2, null);
    expect(steps.map((s) => [s.status, s.approverRole])).toEqual([['PENDING', 'HR_ADMIN'], ['SKIPPED', 'HR_ADMIN']]);
  });

  it('supports any number of steps in configured order', () => {
    const steps = planSteps([MANAGER, HR, { ...HR, step_order: 3, name: 'Second HR' }], 1, 7);
    expect(steps.map((s) => s.status)).toEqual(['PENDING', 'WAITING', 'WAITING']);
  });
});
