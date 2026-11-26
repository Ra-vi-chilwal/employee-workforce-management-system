import { useState } from 'react';
import { Card, Space, Table, Tag, Typography } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { leaveApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { LeaveRequestDrawer } from '../leave/LeaveRequestDrawer';
import { LeaveTable } from '../leave/MyLeavePage';
import type { LeaveSummary } from '../../types';

export function ApprovalsPage() {
  const [openId, setOpenId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: leaveApi.inbox, refetchInterval: 30_000 });
  const handled = useQuery({
    queryKey: ['leave', 'assigned', page],
    queryFn: () => leaveApi.list({ scope: 'assigned', page, pageSize: 10 }),
    placeholderData: keepPreviousData,
  });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>Approvals</Typography.Title>
      <Card title="Waiting for my action">
        <QueryState query={inbox}>
          {(rows) => (
            <Table<LeaveSummary>
              rowKey="id"
              size="small"
              scroll={{ x: 700 }}
              dataSource={rows}
              pagination={false}
              locale={{ emptyText: 'Nothing waiting for you - all caught up.' }}
              onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
              columns={[
                { title: '#', dataIndex: 'id', width: 60 },
                { title: 'Employee', render: (_, r) => `${r.employee.name} (${r.employee.employeeCode})` },
                { title: 'Type', render: (_, r) => r.leaveType.name },
                { title: 'Dates', render: (_, r) => `${r.startDate} → ${r.endDate}` },
                { title: 'Days', dataIndex: 'workingDays', width: 60 },
                { title: 'Step', render: (_, r) => <Tag color="gold">{r.currentStep?.name}</Tag> },
                { title: 'Submitted', render: (_, r) => new Date(r.createdAt).toLocaleDateString() },
              ]}
            />
          )}
        </QueryState>
      </Card>
      <Card title="Requests I'm an approver on">
        <LeaveTable data={handled.data?.items} loading={handled.isFetching} total={handled.data?.total} page={page} onPage={setPage} onOpen={setOpenId} showEmployee />
      </Card>
      {openId && <LeaveRequestDrawer id={openId} onClose={() => setOpenId(null)} />}
    </Space>
  );
}
