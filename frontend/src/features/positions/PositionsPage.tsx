import { useState } from 'react';
import { App, Button, Card, DatePicker, Drawer, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { departmentsApi, employeesApi, positionsApi } from '../../api/endpoints';
import { ErrorState, QueryState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { useDebounced } from '../../hooks/useDebounced';
import { applyFieldErrors, errorMessage } from '../../utils/errors';
import type { Position } from '../../types';

export function PositionsPage() {
  const isHr = useAuth().hasRole('HR_ADMIN');
  const [vacancy, setVacancy] = useState<'all' | 'vacant' | 'filled'>('all');
  const [departmentId, setDepartmentId] = useState<number>();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Position | 'new' | null>(null);
  const [assigning, setAssigning] = useState<Position | null>(null);
  const [historyOf, setHistoryOf] = useState<Position | null>(null);
  const q = useDebounced(search);

  const departments = useQuery({ queryKey: ['departments'], queryFn: () => departmentsApi.list() });
  const list = useQuery({
    queryKey: ['positions', { vacancy, departmentId, q, page }],
    queryFn: () => positionsApi.list({ vacant: vacancy === 'all' ? undefined : vacancy === 'vacant', departmentId, q, page, pageSize: 20 }),
    placeholderData: keepPreviousData,
  });

  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>Positions</Typography.Title>
        {isHr && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>New position</Button>}
      </Space>
      <Card>
        <Space wrap style={{ marginBottom: 16 }}>
          <Segmented value={vacancy} onChange={(v) => { setVacancy(v as any); setPage(1); }}
            options={[{ value: 'all', label: 'All' }, { value: 'vacant', label: 'Vacant' }, { value: 'filled', label: 'Filled' }]} />
          <Select allowClear placeholder="Department" style={{ width: 220 }} value={departmentId}
            options={departments.data?.map((d) => ({ value: d.id, label: d.name }))} onChange={(v) => { setDepartmentId(v); setPage(1); }} />
          <Input.Search allowClear placeholder="Code or title" style={{ width: 220 }} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </Space>
        <Table<Position>
          rowKey="id"
          size="middle"
          scroll={{ x: 800 }}
          loading={list.isFetching}
          dataSource={list.data?.items}
          locale={{ emptyText: vacancy === 'vacant' ? 'No vacant positions' : 'No positions' }}
          pagination={{ current: page, pageSize: 20, total: list.data?.total ?? 0, onChange: setPage }}
          columns={[
            { title: 'Code', dataIndex: 'code', width: 120 },
            { title: 'Title', dataIndex: 'title' },
            { title: 'Department', render: (_, p) => p.department.name },
            {
              title: 'Holder',
              render: (_, p) => (p.holder ? `${p.holder.name} (since ${p.holder.since})` : <Tag color="orange">Vacant</Tag>),
            },
            ...(isHr ? [{
              title: 'Actions', width: 260,
              render: (_: unknown, p: Position) => (
                <Space size="small" wrap>
                  {p.isVacant && <Button size="small" type="primary" ghost onClick={() => setAssigning(p)}>Assign</Button>}
                  <Button size="small" onClick={() => setHistoryOf(p)}>History</Button>
                  <Button size="small" onClick={() => setEditing(p)}>Edit</Button>
                </Space>
              ),
            }] : []),
          ]}
        />
      </Card>
      {editing && <PositionModal position={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {assigning && <AssignModal position={assigning} onClose={() => setAssigning(null)} />}
      {historyOf && <HistoryDrawer position={historyOf} onClose={() => setHistoryOf(null)} />}
    </Space>
  );
}

function PositionModal({ position, onClose }: { position: Position | null; onClose: () => void }) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => departmentsApi.list() });
  const positions = useQuery({ queryKey: ['positions', 'all-options'], queryFn: () => positionsApi.list({ pageSize: 100 }) });
  const save = useMutation({
    mutationFn: (v: any) => position
      ? positionsApi.update(position.id, { title: v.title, departmentId: v.departmentId, reportsToPositionId: v.reportsToPositionId ?? null, version: position.version })
      : positionsApi.create({ code: v.code, title: v.title, departmentId: v.departmentId, reportsToPositionId: v.reportsToPositionId ?? null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['positions'] }); message.success('Saved'); onClose(); },
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); },
  });
  return (
    <Modal open title={position ? `Edit ${position.code}` : 'New position'} onCancel={onClose} onOk={() => form.submit()} confirmLoading={save.isPending}>
      <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}
        initialValues={position ? { code: position.code, title: position.title, departmentId: position.department.id, reportsToPositionId: position.reportsToPositionId ?? undefined } : {}}>
        <Form.Item name="code" label="Code" rules={[{ required: true }, { pattern: /^[A-Za-z0-9_-]{2,30}$/, message: '2-30 letters, digits, - or _' }]}><Input disabled={!!position} /></Form.Item>
        <Form.Item name="title" label="Title" rules={[{ required: true, max: 150 }]}><Input /></Form.Item>
        <Form.Item name="departmentId" label="Department" rules={[{ required: true }]}>
          <Select showSearch optionFilterProp="label" options={departments.data?.map((d) => ({ value: d.id, label: d.name }))} />
        </Form.Item>
        <Form.Item name="reportsToPositionId" label="Reports to position">
          <Select allowClear showSearch optionFilterProp="label"
            options={positions.data?.items.filter((p) => p.id !== position?.id).map((p) => ({ value: p.id, label: `${p.title} (${p.code})` }))} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function AssignModal({ position, onClose }: { position: Position; onClose: () => void }) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const employees = useQuery({
    queryKey: ['employees', 'assign-options', search],
    queryFn: () => employeesApi.list({ q: search, status: 'ACTIVE', pageSize: 20 }),
  });
  const save = useMutation({
    mutationFn: (v: any) => positionsApi.assign(position.id, v.employeeId, v.startDate.format('YYYY-MM-DD')),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['positions'] });
      qc.invalidateQueries({ queryKey: ['employees'] });
      message.success('Assigned');
      onClose();
    },
    // 409 POSITION_OCCUPIED when another HR admin assigned it first
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); qc.invalidateQueries({ queryKey: ['positions'] }); },
  });
  return (
    <Modal open title={`Assign ${position.title} (${position.code})`} onCancel={onClose} onOk={() => form.submit()} confirmLoading={save.isPending}>
      <Form form={form} layout="vertical" initialValues={{ startDate: dayjs() }} onFinish={(v) => save.mutate(v)}>
        <Form.Item name="employeeId" label="Employee" rules={[{ required: true }]}
          extra="If the employee holds another position, it is ended the day before the start date.">
          <Select showSearch filterOption={false} onSearch={setSearch} loading={employees.isFetching}
            options={employees.data?.items.map((e) => ({ value: e.id, label: `${e.firstName} ${e.lastName} (${e.employeeCode})${e.position ? ` - currently ${e.position.code}` : ''}` }))} />
        </Form.Item>
        <Form.Item name="startDate" label="Effective start date" rules={[{ required: true }]}><DatePicker style={{ width: '100%' }} /></Form.Item>
      </Form>
    </Modal>
  );
}

function HistoryDrawer({ position, onClose }: { position: Position; onClose: () => void }) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const history = useQuery({ queryKey: ['position-history', position.id], queryFn: () => positionsApi.history(position.id) });
  const end = useMutation({
    mutationFn: (id: number) => positionsApi.endAssignment(id, dayjs().format('YYYY-MM-DD'), 'Ended by HR'),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['position-history'] }); qc.invalidateQueries({ queryKey: ['positions'] }); message.success('Assignment ended'); },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Drawer open width={720} title={`Assignment history - ${position.title} (${position.code})`} onClose={onClose}>
      <QueryState query={history} isEmpty={(h) => !h.length}>
        {(rows) => (
          <Table size="small" rowKey="id" pagination={false} dataSource={rows}
            columns={[
              { title: 'Employee', render: (_, r) => `${r.employee.name} (${r.employee.employeeCode})` },
              { title: 'From', dataIndex: 'startDate' },
              { title: 'To', render: (_, r) => r.endDate ?? <Tag color="green">Active</Tag> },
              { title: 'Note', dataIndex: 'endReason' },
              {
                title: '', render: (_, r) => r.isActive && (
                  <Popconfirm title="End this assignment today?" onConfirm={() => end.mutate(r.id)}>
                    <Button size="small" danger>End</Button>
                  </Popconfirm>
                ),
              },
            ]} />
        )}
      </QueryState>
    </Drawer>
  );
}
