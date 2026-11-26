import { useState } from 'react';
import { Alert, App, Button, Descriptions, Drawer, Input, Popconfirm, Space, Steps, Tag, Timeline, Typography } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { leaveApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { errorMessage, statusColor } from '../../utils/errors';
import type { LeaveDetail } from '../../types';

const STEP_STATUS: Record<string, 'wait' | 'process' | 'finish' | 'error'> = {
  WAITING: 'wait', PENDING: 'process', APPROVED: 'finish', REJECTED: 'error', SKIPPED: 'wait', CANCELLED: 'wait',
};

/** Request detail: workflow steps, audit history, and approve/reject/cancel actions where allowed. */
export function LeaveRequestDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const detail = useQuery({ queryKey: ['leave-request', id], queryFn: () => leaveApi.get(id) });
  return (
    <Drawer open width={640} title={`Leave request #${id}`} onClose={onClose}>
      <QueryState query={detail}>{(r) => <Detail request={r} />}</QueryState>
    </Drawer>
  );
}

function Detail({ request: r }: { request: LeaveDetail }) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const [comment, setComment] = useState('');

  const refresh = (updated: LeaveDetail) => {
    qc.setQueryData(['leave-request', r.id], updated);
    qc.invalidateQueries({ queryKey: ['leave'] });
    qc.invalidateQueries({ queryKey: ['inbox'] });
    qc.invalidateQueries({ queryKey: ['balances'] });
  };
  const onError = (err: unknown) => {
    message.error(errorMessage(err));
    qc.invalidateQueries({ queryKey: ['leave-request', r.id] }); // e.g. 409: someone acted first - show current state
  };
  const approve = useMutation({ mutationFn: () => leaveApi.approve(r.id, r.currentStep?.stepOrder, comment), onSuccess: (u) => { refresh(u); message.success('Approved'); }, onError });
  const reject = useMutation({ mutationFn: () => leaveApi.reject(r.id, comment, r.currentStep?.stepOrder), onSuccess: (u) => { refresh(u); message.success('Rejected'); }, onError });
  const cancel = useMutation({ mutationFn: () => leaveApi.cancel(r.id), onSuccess: (u) => { refresh(u); message.success('Cancelled'); }, onError });

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Descriptions column={2} size="small" bordered>
        <Descriptions.Item label="Employee" span={2}>{r.employee.name} ({r.employee.employeeCode})</Descriptions.Item>
        <Descriptions.Item label="Type">{r.leaveType.name}</Descriptions.Item>
        <Descriptions.Item label="Status"><Tag color={statusColor[r.status]}>{r.status}</Tag></Descriptions.Item>
        <Descriptions.Item label="Dates">{r.startDate} → {r.endDate}</Descriptions.Item>
        <Descriptions.Item label="Working days">{r.workingDays}</Descriptions.Item>
        <Descriptions.Item label="Reason" span={2}>{r.reason}</Descriptions.Item>
      </Descriptions>

      <div>
        <Typography.Title level={5}>Approval steps</Typography.Title>
        <Steps
          direction="vertical"
          size="small"
          items={r.steps.map((s) => ({
            status: STEP_STATUS[s.status],
            title: <>{s.name} <Tag color={statusColor[s.status]}>{s.status}</Tag></>,
            description: (
              <>
                <div>Approver: {s.assignee?.name ?? `any ${String(s.approverRole).replace('_', ' ')}`}</div>
                {s.actedBy && <div>{s.status === 'APPROVED' ? 'Approved' : 'Rejected'} by {s.actedBy.name} on {new Date(s.actedAt!).toLocaleString()}</div>}
                {s.comment && <div><i>{s.comment}</i></div>}
              </>
            ),
          }))}
        />
      </div>

      {r.canAct && (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Alert type="info" showIcon message={`You are the approver for "${r.currentStep?.name}".`} />
          <Input.TextArea rows={2} placeholder="Comment (required when rejecting)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
          <Space>
            <Button type="primary" loading={approve.isPending} disabled={reject.isPending} onClick={() => approve.mutate()}>Approve</Button>
            <Button danger loading={reject.isPending} disabled={approve.isPending || !comment.trim()} onClick={() => reject.mutate()}>Reject</Button>
          </Space>
        </Space>
      )}
      {r.canCancel && (
        <Popconfirm title="Cancel this request?" onConfirm={() => cancel.mutate()}>
          <Button danger loading={cancel.isPending}>Cancel request</Button>
        </Popconfirm>
      )}

      <div>
        <Typography.Title level={5}>History</Typography.Title>
        <Timeline
          items={r.history.map((h) => ({
            color: h.action === 'REJECTED' ? 'red' : h.action === 'APPROVED' ? 'green' : 'gray',
            children: (
              <>
                <Typography.Text strong>{h.action}</Typography.Text>
                {h.stepOrder ? ` (step ${h.stepOrder})` : ''} by {h.actor?.name ?? 'system'}
                <Typography.Text type="secondary"> · {new Date(h.at).toLocaleString()}</Typography.Text>
                {h.comment && <div><i>{h.comment}</i></div>}
              </>
            ),
          }))}
        />
      </div>
    </Space>
  );
}
