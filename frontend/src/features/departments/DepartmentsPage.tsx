import { useState } from 'react';
import { App, Button, Card, Form, Input, Modal, Select, Space, Switch, Tag, Tree, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { departmentsApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { applyFieldErrors, errorMessage } from '../../utils/errors';
import type { Department } from '../../types';
import { departmentTreeData } from '../org-tree/treeData';

export function DepartmentsPage() {
  const isHr = useAuth().hasRole('HR_ADMIN');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [editing, setEditing] = useState<Department | 'new' | null>(null);
  const { message } = App.useApp();
  const qc = useQueryClient();
  const tree = useQuery({ queryKey: ['departments', 'tree', includeInactive], queryFn: () => departmentsApi.tree(includeInactive) });

  const toggle = useMutation({
    mutationFn: (d: Department) => (d.isActive ? departmentsApi.deactivate(d.id) : departmentsApi.activate(d.id)),
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ['departments'] }); message.success(`${d.name} ${d.isActive ? 'activated' : 'deactivated'}`); },
    onError: (err) => message.error(errorMessage(err)),
  });

  const renderNode = (d: Department) => (
    <Space size="small" wrap>
      <Typography.Text strong={!d.parentId}>{d.name}</Typography.Text>
      <Tag>{d.code}</Tag>
      <Typography.Text type="secondary">{d.activeEmployeeCount} active employee(s)</Typography.Text>
      {!d.isActive && <Tag color="default">INACTIVE</Tag>}
      {isHr && (
        <>
          <Button size="small" type="link" onClick={(e) => { e.stopPropagation(); setEditing(d); }}>Edit</Button>
          <Button size="small" type="link" danger={d.isActive} onClick={(e) => { e.stopPropagation(); toggle.mutate(d); }}>
            {d.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </>
      )}
    </Space>
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>Departments</Typography.Title>
        {isHr && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>New department</Button>}
      </Space>
      <Card extra={<Space>Show inactive <Switch size="small" checked={includeInactive} onChange={setIncludeInactive} /></Space>}>
        {!isHr && <Typography.Paragraph type="secondary">Read-only view. Departments are managed by HR.</Typography.Paragraph>}
        <QueryState query={tree} isEmpty={(t) => !t.length}>
          {(nodes) => <Tree showLine defaultExpandAll selectable={false} treeData={departmentTreeData(nodes, renderNode)} />}
        </QueryState>
      </Card>
      {editing && <DepartmentModal department={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Space>
  );
}

function DepartmentModal({ department, onClose }: { department: Department | null; onClose: () => void }) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ['departments'], queryFn: () => departmentsApi.list() });

  const save = useMutation({
    mutationFn: (v: any) => department
      ? departmentsApi.update(department.id, { name: v.name, parentId: v.parentId ?? null, version: department.version })
      : departmentsApi.create({ code: v.code, name: v.name, parentId: v.parentId ?? null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['departments'] }); message.success('Saved'); onClose(); },
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); },
  });

  return (
    <Modal open title={department ? `Edit ${department.name}` : 'New department'} onCancel={onClose} onOk={() => form.submit()} confirmLoading={save.isPending}>
      <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}
        initialValues={department ? { code: department.code, name: department.name, parentId: department.parentId ?? undefined } : {}}>
        <Form.Item name="code" label="Code" rules={[{ required: true }, { pattern: /^[A-Za-z0-9_-]{2,30}$/, message: '2-30 letters, digits, - or _' }]}>
          <Input disabled={!!department} />
        </Form.Item>
        <Form.Item name="name" label="Name" rules={[{ required: true, max: 150 }]}><Input /></Form.Item>
        <Form.Item name="parentId" label="Parent department" extra="A department cannot be moved under itself or one of its sub-departments.">
          <Select allowClear showSearch optionFilterProp="label"
            options={all.data?.filter((d) => d.id !== department?.id).map((d) => ({ value: d.id, label: `${d.name} (${d.code})` }))} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
