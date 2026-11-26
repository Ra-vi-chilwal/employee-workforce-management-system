import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Row, Select, Space, Table, Tag, Typography } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { workflowsApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { errorMessage } from '../../utils/errors';
import type { Workflow, WorkflowStep } from '../../types';

export function WorkflowPage() {
  const active = useQuery({ queryKey: ['workflow', 'LEAVE'], queryFn: () => workflowsApi.active() });
  const versions = useQuery({ queryKey: ['workflow', 'LEAVE', 'versions'], queryFn: () => workflowsApi.versions() });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>Leave approval workflow</Typography.Title>
      <Alert
        type="info"
        showIcon
        message="Steps run top to bottom. Saving creates a new version; requests already in progress keep the steps they started with."
      />
      <QueryState query={active}>{(wf) => <Editor key={wf.version} workflow={wf} />}</QueryState>
      <Card title="Version history">
        <QueryState query={versions}>
          {(rows) => (
            <Table<Workflow>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={rows}
              columns={[
                { title: 'Version', render: (_, w) => <>v{w.version} {w.isActive && <Tag color="green">active</Tag>}</> },
                { title: 'Steps', render: (_, w) => w.steps.map((s) => s.name + (s.minLeaveDays ? ` (${s.minLeaveDays}+ days)` : '')).join(' → ') },
                { title: 'Requests', render: (_, w) => `${w.totalRequests} total, ${w.inFlightRequests} in progress` },
                { title: 'Saved', render: (_, w) => `${new Date(w.createdAt).toLocaleString()}${w.createdBy ? ` by ${w.createdBy}` : ''}` },
              ]}
            />
          )}
        </QueryState>
      </Card>
    </Space>
  );
}

function Editor({ workflow }: { workflow: Workflow }) {
  const [form] = Form.useForm<{ steps: WorkflowStep[] }>();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (steps: WorkflowStep[]) => workflowsApi.save({
      expectedVersion: workflow.version,
      steps: steps.map((s) => ({
        name: s.name,
        approverType: s.approverType,
        approverRole: s.approverType === 'ROLE' ? s.approverRole : null,
        minLeaveDays: s.minLeaveDays || null,
      })),
    }),
    onSuccess: (wf) => { qc.invalidateQueries({ queryKey: ['workflow'] }); message.success(`Saved as version ${wf.version}`); },
    onError: (err) => message.error(errorMessage(err)), // 409 STALE_VERSION if another admin saved first
  });

  return (
    <Card title={`Current configuration (v${workflow.version})`}>
      <Form form={form} layout="vertical" initialValues={{ steps: workflow.steps }} onFinish={(v) => save.mutate(v.steps)}>
        <Form.List name="steps" rules={[{ validator: (_, v) => (v?.length ? Promise.resolve() : Promise.reject(new Error('Add at least one step'))) }]}>
          {(fields, { add, remove, move }, { errors }) => (
            <>
              {fields.map((field, index) => (
                <Card key={field.key} size="small" style={{ marginBottom: 12 }} title={`Step ${index + 1}`}
                  extra={
                    <Space>
                      <Button size="small" icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => move(index, index - 1)} />
                      <Button size="small" icon={<ArrowDownOutlined />} disabled={index === fields.length - 1} onClick={() => move(index, index + 1)} />
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(field.name)} />
                    </Space>
                  }>
                  <Row gutter={12}>
                    <Col xs={24} md={8}>
                      <Form.Item name={[field.name, 'name']} label="Name" rules={[{ required: true, max: 100 }]}><Input /></Form.Item>
                    </Col>
                    <Col xs={24} md={6}>
                      <Form.Item name={[field.name, 'approverType']} label="Approver" rules={[{ required: true }]}>
                        <Select options={[{ value: 'REPORTING_MANAGER', label: "Requester's manager" }, { value: 'ROLE', label: 'Anyone with role' }]} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={5}>
                      <Form.Item noStyle shouldUpdate>
                        {() => form.getFieldValue(['steps', field.name, 'approverType']) === 'ROLE' && (
                          <Form.Item name={[field.name, 'approverRole']} label="Role" rules={[{ required: true }]}>
                            <Select options={[{ value: 'HR_ADMIN', label: 'HR Administrator' }, { value: 'MANAGER', label: 'Manager' }]} />
                          </Form.Item>
                        )}
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={5}>
                      <Form.Item name={[field.name, 'minLeaveDays']} label="Only if days ≥" tooltip="Leave empty to always require this step">
                        <InputNumber min={1} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                  </Row>
                </Card>
              ))}
              <Form.ErrorList errors={errors} />
              <Space>
                <Button icon={<PlusOutlined />} onClick={() => add({ name: 'HR approval', approverType: 'ROLE', approverRole: 'HR_ADMIN' })}>Add step</Button>
                <Button type="primary" htmlType="submit" loading={save.isPending}>Save as new version</Button>
              </Space>
            </>
          )}
        </Form.List>
      </Form>
    </Card>
  );
}
