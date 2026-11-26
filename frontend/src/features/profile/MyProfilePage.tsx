import { useState } from 'react';
import { App, Button, Card, Col, Descriptions, Form, Input, Row, Space, Steps, Table, Tag, Typography } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { employeesApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { applyFieldErrors, errorMessage, roleLabel, statusColor } from '../../utils/errors';
import type { Employee } from '../../types';

const SELF_FIELDS = ['phone', 'homeAddress', 'personalEmail', 'emergencyContactName', 'emergencyContactPhone'] as const;

export function MyProfilePage() {
  const { user } = useAuth();
  const me = useQuery({ queryKey: ['employee', 'me'], queryFn: employeesApi.me });
  const line = useQuery({ queryKey: ['reporting-line', user!.employeeId], queryFn: () => employeesApi.reportingLine(user!.employeeId) });
  const positions = useQuery({ queryKey: ['positions-of', user!.employeeId], queryFn: () => employeesApi.positions(user!.employeeId) });
  const [editing, setEditing] = useState(false);

  return (
    <QueryState query={me}>
      {(emp) => (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Title level={3} style={{ margin: 0 }}>My profile</Typography.Title>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={14}>
              <Card
                title={`${emp.firstName} ${emp.lastName}`}
                extra={!editing && <Button icon={<EditOutlined />} onClick={() => setEditing(true)}>Edit personal details</Button>}
              >
                {editing ? <SelfServiceForm employee={emp} onDone={() => setEditing(false)} /> : <ProfileDetails emp={emp} />}
              </Card>
            </Col>
            <Col xs={24} lg={10}>
              <Card title="My reporting line" style={{ marginBottom: 16 }}>
                <QueryState query={line} isEmpty={(d) => d.length === 0}>
                  {(nodes) => (
                    <Steps
                      direction="vertical"
                      size="small"
                      current={-1}
                      items={[...nodes].reverse().map((n) => ({
                        title: n.name,
                        description: `${n.positionTitle ?? 'No position'} · ${n.departmentName}`,
                        status: n.id === emp.id ? 'process' : 'wait',
                      }))}
                    />
                  )}
                </QueryState>
              </Card>
              <Card title="Position history">
                <QueryState query={positions}>
                  {(rows) => (
                    <Table
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={rows}
                      locale={{ emptyText: 'No position assignments yet' }}
                      columns={[
                        { title: 'Position', render: (_, r) => `${r.position.title} (${r.position.code})` },
                        { title: 'From', dataIndex: 'startDate' },
                        { title: 'To', render: (_, r) => r.endDate ?? <Tag color="green">Current</Tag> },
                      ]}
                    />
                  )}
                </QueryState>
              </Card>
            </Col>
          </Row>
        </Space>
      )}
    </QueryState>
  );
}

function ProfileDetails({ emp }: { emp: Employee }) {
  return (
    <Descriptions column={{ xs: 1, sm: 2 }} size="small" bordered>
      <Descriptions.Item label="Employee ID">{emp.employeeCode}</Descriptions.Item>
      <Descriptions.Item label="Status"><Tag color={statusColor[emp.employmentStatus]}>{emp.employmentStatus}</Tag></Descriptions.Item>
      <Descriptions.Item label="Work email">{emp.email}</Descriptions.Item>
      <Descriptions.Item label="Role">{emp.role ? roleLabel[emp.role] : '-'}</Descriptions.Item>
      <Descriptions.Item label="Department">{emp.department.name}</Descriptions.Item>
      <Descriptions.Item label="Position">{emp.position?.title ?? '-'}</Descriptions.Item>
      <Descriptions.Item label="Manager">{emp.manager?.name ?? '-'}</Descriptions.Item>
      <Descriptions.Item label="Date of joining">{emp.dateOfJoining}</Descriptions.Item>
      <Descriptions.Item label="Phone">{emp.phone ?? '-'}</Descriptions.Item>
      <Descriptions.Item label="Personal email">{emp.personalEmail ?? '-'}</Descriptions.Item>
      <Descriptions.Item label="Home address" span={2}>{emp.homeAddress ?? '-'}</Descriptions.Item>
      <Descriptions.Item label="Emergency contact" span={2}>
        {emp.emergencyContactName ?? '-'} {emp.emergencyContactPhone ? `(${emp.emergencyContactPhone})` : ''}
      </Descriptions.Item>
    </Descriptions>
  );
}

function SelfServiceForm({ employee, onDone }: { employee: Employee; onDone: () => void }) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: employeesApi.updateMe,
    onSuccess: (updated) => {
      qc.setQueryData(['employee', 'me'], updated);
      message.success('Profile updated');
      onDone();
    },
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); },
  });

  const initial = Object.fromEntries(SELF_FIELDS.map((f) => [f, employee[f] ?? '']));
  return (
    <Form form={form} layout="vertical" initialValues={initial} onFinish={(v) => mutation.mutate(
      Object.fromEntries(Object.entries(v).map(([k, val]) => [k, val === '' ? null : val])),
    )}>
      <Typography.Paragraph type="secondary">
        You can change these personal details. Name, work email, department, position and manager are managed by HR.
      </Typography.Paragraph>
      <Form.Item name="phone" label="Phone" rules={[{ pattern: /^[+0-9()\-\s]{6,30}$/, message: 'Invalid phone number' }]}><Input /></Form.Item>
      <Form.Item name="personalEmail" label="Personal email" rules={[{ type: 'email' }]}><Input /></Form.Item>
      <Form.Item name="homeAddress" label="Home address" rules={[{ max: 500 }]}><Input.TextArea rows={2} /></Form.Item>
      <Row gutter={12}>
        <Col xs={24} sm={12}><Form.Item name="emergencyContactName" label="Emergency contact name"><Input /></Form.Item></Col>
        <Col xs={24} sm={12}><Form.Item name="emergencyContactPhone" label="Emergency contact phone" rules={[{ pattern: /^[+0-9()\-\s]{6,30}$/, message: 'Invalid phone number' }]}><Input /></Form.Item></Col>
      </Row>
      <Space>
        <Button type="primary" htmlType="submit" loading={mutation.isPending}>Save</Button>
        <Button onClick={onDone}>Cancel</Button>
      </Space>
    </Form>
  );
}
