import { useState } from 'react';
import { App, Button, Card, Input, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { SorterResult } from 'antd/es/table/interface';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { departmentsApi, employeesApi } from '../../api/endpoints';
import { ErrorState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { useDebounced } from '../../hooks/useDebounced';
import { errorMessage, statusColor } from '../../utils/errors';
import type { Employee } from '../../types';
import { EmployeeFormDrawer } from './EmployeeFormDrawer';

const SORT_KEYS: Record<string, string> = {
  employeeCode: 'employeeCode', name: 'firstName', email: 'email', department: 'department', dateOfJoining: 'dateOfJoining',
};

/** HR: organization-wide management. Manager: read-only team directory (the API scopes the rows). */
export function EmployeesPage({ mode }: { mode: 'hr' | 'team' }) {
  const { hasRole } = useAuth();
  const isHr = hasRole('HR_ADMIN') && mode === 'hr';
  const { message, modal } = App.useApp();
  const qc = useQueryClient();

  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState<number>();
  const [status, setStatus] = useState<string>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [sort, setSort] = useState<{ by: string; dir: 'asc' | 'desc' }>({ by: 'employeeCode', dir: 'asc' });
  const [editing, setEditing] = useState<Employee | 'new' | null>(null);
  const q = useDebounced(search);

  const departments = useQuery({ queryKey: ['departments'], queryFn: () => departmentsApi.list() });
  const list = useQuery({
    queryKey: ['employees', { q, departmentId, status, page, pageSize, sort }],
    queryFn: () => employeesApi.list({ q, departmentId, status, page, pageSize, sortBy: sort.by, sortDir: sort.dir }),
    placeholderData: keepPreviousData,
  });

  const deactivate = useMutation({
    mutationFn: employeesApi.deactivate,
    onSuccess: ({ summary }) => {
      qc.invalidateQueries({ queryKey: ['employees'] });
      modal.info({
        title: 'Employee deactivated',
        content: (
          <ul style={{ paddingLeft: 18 }}>
            <li>{summary.reportsReassigned} direct report(s) moved to their manager</li>
            <li>{summary.approvalsReassigned} pending approval(s) re-routed</li>
            <li>{summary.requestsCancelled} own pending leave request(s) cancelled</li>
            <li>Active position ended; history preserved</li>
          </ul>
        ),
      });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const activate = useMutation({
    mutationFn: employeesApi.activate,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['employees'] }); message.success('Employee re-activated'); },
    onError: (err) => message.error(errorMessage(err)),
  });

  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>{isHr ? 'Employees' : 'Team directory'}</Typography.Title>
        {isHr && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>New employee</Button>}
      </Space>
      <Card>
        <Space wrap style={{ marginBottom: 16 }}>
          <Input.Search
            allowClear
            placeholder="Search name, email or employee ID"
            style={{ width: 280 }}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
          <Select
            allowClear
            placeholder="Department"
            style={{ width: 220 }}
            value={departmentId}
            loading={departments.isLoading}
            options={departments.data?.map((d) => ({ value: d.id, label: d.name }))}
            onChange={(v) => { setDepartmentId(v); setPage(1); }}
          />
          <Select
            allowClear
            placeholder="Status"
            style={{ width: 140 }}
            value={status}
            options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]}
            onChange={(v) => { setStatus(v); setPage(1); }}
          />
        </Space>
        <Table<Employee>
          rowKey="id"
          size="middle"
          scroll={{ x: 900 }}
          loading={list.isFetching}
          dataSource={list.data?.items}
          locale={{ emptyText: q || departmentId || status ? 'No employees match these filters' : 'No employees yet' }}
          pagination={{
            current: page, pageSize, total: list.data?.total ?? 0, showSizeChanger: true,
            showTotal: (t) => `${t} employees`,
            onChange: (p, s) => { setPage(p); setPageSize(s); },
          }}
          onChange={(_p, _f, sorter) => {
            const s = sorter as SorterResult<Employee>;
            setSort(s.order ? { by: SORT_KEYS[String(s.columnKey)] ?? 'employeeCode', dir: s.order === 'descend' ? 'desc' : 'asc' } : { by: 'employeeCode', dir: 'asc' });
          }}
          columns={[
            { key: 'employeeCode', title: 'ID', dataIndex: 'employeeCode', sorter: true, width: 110 },
            {
              key: 'name', title: 'Name', sorter: true,
              render: (_, e) => <Link to={`/employees/${e.id}`}>{e.firstName} {e.lastName}</Link>,
            },
            { key: 'email', title: 'Email', dataIndex: 'email', sorter: true },
            { key: 'department', title: 'Department', sorter: true, render: (_, e) => e.department.name },
            { title: 'Position', render: (_, e) => e.position?.title ?? <Typography.Text type="secondary">-</Typography.Text> },
            { title: 'Manager', render: (_, e) => e.manager?.name ?? '-' },
            { key: 'dateOfJoining', title: 'Joined', dataIndex: 'dateOfJoining', sorter: true, width: 110 },
            { title: 'Status', width: 100, render: (_, e) => <Tag color={statusColor[e.employmentStatus]}>{e.employmentStatus}</Tag> },
            ...(isHr ? [{
              title: 'Actions', fixed: 'right' as const, width: 170,
              render: (_: unknown, e: Employee) => (
                <Space size="small">
                  <Button size="small" onClick={() => setEditing(e)}>Edit</Button>
                  {e.employmentStatus === 'ACTIVE' ? (
                    <Popconfirm
                      title="Deactivate employee?"
                      description="Reports move to their manager, position ends, pending approvals are re-routed."
                      okText="Deactivate"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => deactivate.mutate(e.id)}
                    >
                      <Button size="small" danger>Deactivate</Button>
                    </Popconfirm>
                  ) : (
                    <Button size="small" onClick={() => activate.mutate(e.id)}>Activate</Button>
                  )}
                </Space>
              ),
            }] : []),
          ]}
        />
      </Card>
      {isHr && editing && (
        <EmployeeFormDrawer employee={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </Space>
  );
}
