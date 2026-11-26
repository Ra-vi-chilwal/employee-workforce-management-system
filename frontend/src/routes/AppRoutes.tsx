import { Navigate, Route, Routes } from 'react-router-dom';
import { RequireAuth, RequireRole } from '../auth/guards';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/layout/AppLayout';
import { NotFoundPage } from '../components/feedback/PageState';
import { LoginPage } from '../features/auth/LoginPage';
import { MyProfilePage } from '../features/profile/MyProfilePage';
import { EmployeesPage } from '../features/employees/EmployeesPage';
import { EmployeeDetailPage } from '../features/employees/EmployeeDetailPage';
import { DepartmentsPage } from '../features/departments/DepartmentsPage';
import { PositionsPage } from '../features/positions/PositionsPage';
import { OrgChartPage } from '../features/org-tree/OrgChartPage';
import { MyLeavePage } from '../features/leave/MyLeavePage';
import { TeamLeavePage } from '../features/leave/TeamLeavePage';
import { ApprovalsPage } from '../features/approvals/ApprovalsPage';
import { ImportsPage } from '../features/imports/ImportsPage';
import { WorkflowPage } from '../features/workflows/WorkflowPage';

function Home() {
  const { user } = useAuth();
  if (user?.role === 'HR_ADMIN') return <Navigate to="/employees" replace />;
  if (user?.role === 'MANAGER') return <Navigate to="/approvals" replace />;
  return <Navigate to="/profile" replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="profile" element={<MyProfilePage />} />
        <Route path="leave" element={<MyLeavePage />} />
        <Route path="org" element={<OrgChartPage />} />
        <Route path="departments" element={<DepartmentsPage />} />
        <Route path="positions" element={<PositionsPage />} />
        <Route path="employees/:id" element={<EmployeeDetailPage />} />
        <Route path="approvals" element={<RequireRole roles={['MANAGER', 'HR_ADMIN']}><ApprovalsPage /></RequireRole>} />
        <Route path="team" element={<RequireRole roles={['MANAGER']}><EmployeesPage mode="team" /></RequireRole>} />
        <Route path="team-leave" element={<RequireRole roles={['MANAGER']}><TeamLeavePage scope="team" /></RequireRole>} />
        <Route path="employees" element={<RequireRole roles={['HR_ADMIN']}><EmployeesPage mode="hr" /></RequireRole>} />
        <Route path="all-leave" element={<RequireRole roles={['HR_ADMIN']}><TeamLeavePage scope="all" /></RequireRole>} />
        <Route path="imports" element={<RequireRole roles={['HR_ADMIN']}><ImportsPage /></RequireRole>} />
        <Route path="workflow" element={<RequireRole roles={['HR_ADMIN']}><WorkflowPage /></RequireRole>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
