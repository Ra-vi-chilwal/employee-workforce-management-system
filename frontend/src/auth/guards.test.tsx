import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from './AuthContext';
import { RequireRole } from './guards';
import type { Me, Role } from '../types';

function renderAs(role: Role | null, allowed: Role[]) {
  const user: Me | null = role
    ? { userId: 1, employeeId: 1, employeeCode: 'E1', role, email: 'x@y.z', firstName: 'X', lastName: 'Y', departmentId: 1, managerId: null }
    : null;
  return render(
    <MemoryRouter>
      <AuthContext.Provider value={{ user, loading: false, login: async () => user!, logout: () => {}, hasRole: (...r) => !!user && r.includes(user.role) }}>
        <RequireRole roles={allowed}><div>secret page</div></RequireRole>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe('RequireRole', () => {
  it('renders the page for an allowed role', () => {
    renderAs('HR_ADMIN', ['HR_ADMIN']);
    expect(screen.getByText('secret page')).toBeTruthy();
  });

  it('shows the unauthorized state for other roles', () => {
    renderAs('EMPLOYEE', ['HR_ADMIN']);
    expect(screen.queryByText('secret page')).toBeNull();
    expect(screen.getByText('Not allowed')).toBeTruthy();
  });
});
