import { useState } from 'react';
import { Alert, App, Button, Card, Col, DatePicker, Form, Input, Row, Select, Space, Statistic, Table, Tag, Typography } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { leaveApi } from '../../api/endpoints';
import { ErrorState, QueryState } from '../../components/feedback/PageState';
import { applyFieldErrors, errorMessage, statusColor } from '../../utils/errors';
import { countWorkingDays } from '../../utils/workingDays';
import type { LeaveSummary } from '../../types';
import { LeaveRequestDrawer } from './LeaveRequestDrawer';

export function MyLeavePage() {
  const [year, setYear] = useState(dayjs().year());
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>();
  const [openId, setOpenId] = useState<number | null>(null);
  const balances = useQuery({ queryKey: ['balances', 'me', year], queryFn: () => leaveApi.balances({ year }) });
  const requests = useQuery({
    queryKey: ['leave', 'mine', page, status],
    queryFn: () => leaveApi.list({ scope: 'mine', page, pageSize: 10, status }),
    placeholderData: keepPreviousData,
  });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>My leave</Typography.Title>
      <Card title="Balance" extra={
        <Select value={year} onChange={setYear} style={{ width: 100 }}
          options={[year - 1, dayjs().year(), dayjs().year() + 1].filter((v, i, a) => a.indexOf(v) === i).map((y) => ({ value: y, label: y }))} />
      }>
        <QueryState query={balances}>
          {(b) => (
            <Row gutter={[16, 16]}>
              {b.balances.map((x) => (
                <Col xs={24} sm={8} key={x.leaveTypeId}>
                  <Card size="small">
                    <Statistic title={x.name} value={x.available} suffix={`/ ${x.allocated} available`} />
                    <Typography.Text type="secondary">Used {x.used} · Pending {x.pending}</Typography.Text>
                  </Card>
                </Col>
              ))}
            </Row>
          )}
        </QueryState>
      </Card>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={9}><ApplyForm /></Col>
        <Col xs={24} lg={15}>
          <Card title="My requests" extra={
            <Select allowClear placeholder="Status" style={{ width: 140 }} value={status} onChange={(v) => { setStatus(v); setPage(1); }}
              options={['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].map((s) => ({ value: s, label: s }))} />
          }>
            {requests.error && !requests.data ? <ErrorState error={requests.error} /> : (
              <LeaveTable data={requests.data?.items} loading={requests.isFetching} total={requests.data?.total} page={page} onPage={setPage} onOpen={setOpenId} showEmployee={false} />
            )}
          </Card>
        </Col>
      </Row>
      {openId && <LeaveRequestDrawer id={openId} onClose={() => setOpenId(null)} />}
    </Space>
  );
}

function ApplyForm() {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const types = useQuery({ queryKey: ['leave-types'], queryFn: leaveApi.types });
  const range: [Dayjs, Dayjs] | undefined = Form.useWatch('range', form);
  const days = range?.[0] && range?.[1] ? countWorkingDays(range[0].format('YYYY-MM-DD'), range[1].format('YYYY-MM-DD')) : null;

  const apply = useMutation({
    mutationFn: (v: any) => leaveApi.apply({
      leaveTypeId: v.leaveTypeId, startDate: v.range[0].format('YYYY-MM-DD'), endDate: v.range[1].format('YYYY-MM-DD'), reason: v.reason,
    }),
    onSuccess: (r) => {
      message.success(r.status === 'APPROVED' ? 'Leave approved automatically' : `Submitted - waiting for ${r.currentStep?.approver}`);
      form.resetFields();
      qc.invalidateQueries({ queryKey: ['leave'] });
      qc.invalidateQueries({ queryKey: ['balances'] });
    },
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); },
  });

  return (
    <Card title="Apply for leave">
      <Form form={form} layout="vertical" onFinish={(v) => apply.mutate(v)}>
        <Form.Item name="leaveTypeId" label="Leave type" rules={[{ required: true }]}>
          <Select loading={types.isLoading} options={types.data?.map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>
        <Form.Item name="range" label="Dates" rules={[
          { required: true, message: 'Select start and end dates' },
          { validator: (_, v) => (v && v[0].year() !== v[1].year() ? Promise.reject(new Error('Split requests that span two years')) : Promise.resolve()) },
        ]}>
          <DatePicker.RangePicker style={{ width: '100%' }} />
        </Form.Item>
        {days !== null && (
          <Alert style={{ marginBottom: 16 }} type={days === 0 ? 'warning' : 'info'} showIcon
            message={days === 0 ? 'These dates contain no working days' : `${days} working day(s) (Mon-Fri)`} />
        )}
        <Form.Item name="reason" label="Reason" rules={[{ required: true, min: 3, max: 1000 }]}>
          <Input.TextArea rows={3} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={apply.isPending} block>Submit request</Button>
      </Form>
    </Card>
  );
}

export function LeaveTable({ data, loading, total, page, onPage, onOpen, showEmployee }: {
  data?: LeaveSummary[]; loading: boolean; total?: number; page: number; onPage: (p: number) => void;
  onOpen: (id: number) => void; showEmployee: boolean;
}) {
  return (
    <Table<LeaveSummary>
      rowKey="id"
      size="small"
      scroll={{ x: 700 }}
      loading={loading}
      dataSource={data}
      locale={{ emptyText: 'No leave requests' }}
      pagination={{ current: page, pageSize: 10, total: total ?? 0, onChange: onPage }}
      onRow={(r) => ({ onClick: () => onOpen(r.id), style: { cursor: 'pointer' } })}
      columns={[
        { title: '#', dataIndex: 'id', width: 60 },
        ...(showEmployee ? [{ title: 'Employee', render: (_: unknown, r: LeaveSummary) => r.employee.name }] : []),
        { title: 'Type', render: (_, r) => r.leaveType.name },
        { title: 'Dates', render: (_, r) => `${r.startDate} → ${r.endDate}` },
        { title: 'Days', dataIndex: 'workingDays', width: 60 },
        { title: 'Status', render: (_, r) => <Tag color={statusColor[r.status]}>{r.status}</Tag> },
        { title: 'Waiting on', render: (_, r) => (r.currentStep ? `${r.currentStep.name}: ${r.currentStep.approver}` : '-') },
      ]}
    />
  );
}
