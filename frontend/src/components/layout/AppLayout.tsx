import { useState } from 'react';
import { Avatar, Button, Dropdown, Layout, Menu, Tag, Typography } from 'antd';
import {
  ApartmentOutlined, AuditOutlined, CalendarOutlined, CheckSquareOutlined, ClusterOutlined, IdcardOutlined,
  LogoutOutlined, SettingOutlined, TeamOutlined, UploadOutlined, UserOutlined, SolutionOutlined,
} from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { roleLabel } from '../../utils/errors';
import type { Role } from '../../types';

interface NavItem { key: string; label: string; icon: React.ReactNode; roles?: Role[] }

/** Navigation by role. Items are hidden for convenience only; the API enforces every rule. */
const NAV: NavItem[] = [
  { key: '/profile', label: 'My profile', icon: <IdcardOutlined /> },
  { key: '/leave', label: 'My leave', icon: <CalendarOutlined /> },
  { key: '/approvals', label: 'Approvals', icon: <CheckSquareOutlined />, roles: ['MANAGER', 'HR_ADMIN'] },
  { key: '/team-leave', label: 'Team leave', icon: <AuditOutlined />, roles: ['MANAGER'] },
  { key: '/all-leave', label: 'All leave', icon: <AuditOutlined />, roles: ['HR_ADMIN'] },
  { key: '/employees', label: 'Employees', icon: <TeamOutlined />, roles: ['HR_ADMIN'] },
  { key: '/team', label: 'Team directory', icon: <TeamOutlined />, roles: ['MANAGER'] },
  { key: '/org', label: 'Organization chart', icon: <ClusterOutlined /> },
  { key: '/departments', label: 'Departments', icon: <ApartmentOutlined /> },
  { key: '/positions', label: 'Positions', icon: <SolutionOutlined /> },
  { key: '/imports', label: 'Bulk import', icon: <UploadOutlined />, roles: ['HR_ADMIN'] },
  { key: '/workflow', label: 'Approval workflow', icon: <SettingOutlined />, roles: ['HR_ADMIN'] },
];

export function AppLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const items = NAV.filter((n) => !n.roles || (user && n.roles.includes(user.role)));
  const selected = items.find((n) => location.pathname.startsWith(n.key))?.key;

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Sider collapsible collapsed={collapsed} onCollapse={setCollapsed} breakpoint="lg" theme="light" width={220}>
        <div style={{ padding: 16, fontWeight: 700, fontSize: collapsed ? 14 : 16, whiteSpace: 'nowrap', overflow: 'hidden' }}>
          {collapsed ? 'EWMS' : 'Workforce Mgmt'}
        </div>
        <Menu
          mode="inline"
          selectedKeys={selected ? [selected] : []}
          items={items.map((n) => ({ key: n.key, icon: n.icon, label: <Link to={n.key}>{n.label}</Link> }))}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header style={{ background: '#fff', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, paddingInline: 16 }}>
          {user && (
            <Dropdown
              menu={{ items: [{ key: 'logout', icon: <LogoutOutlined />, label: 'Log out', onClick: logout }] }}
              trigger={['click']}
            >
              <Button type="text" style={{ height: 48 }}>
                <Avatar size="small" icon={<UserOutlined />} />
                <Typography.Text strong style={{ marginInline: 8 }}>{user.firstName} {user.lastName}</Typography.Text>
                <Tag color={user.role === 'HR_ADMIN' ? 'purple' : user.role === 'MANAGER' ? 'blue' : 'default'}>{roleLabel[user.role]}</Tag>
              </Button>
            </Dropdown>
          )}
        </Layout.Header>
        <Layout.Content style={{ padding: 16, maxWidth: 1400, width: '100%', margin: '0 auto' }}>
          <Outlet />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
