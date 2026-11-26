import { useState } from 'react';
import { Card, Select, Space, Typography } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { leaveApi } from '../../api/endpoints';
import { ErrorState } from '../../components/feedback/PageState';
import { LeaveRequestDrawer } from './LeaveRequestDrawer';
import { LeaveTable } from './MyLeavePage';

/** Manager: leave of direct + indirect reports (scope=team). HR: organization-wide (scope=all). */
export function TeamLeavePage({ scope }: { scope: 'team' | 'all' }) {
  const [status, setStatus] = useState<string>();
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);
  const list = useQuery({
    queryKey: ['leave', scope, status, page],
    queryFn: () => leaveApi.list({ scope, status, page, pageSize: 10 }),
    placeholderData: keepPreviousData,
  });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>{scope === 'all' ? 'All leave requests' : 'Team leave'}</Typography.Title>
      <Card extra={
        <Select allowClear placeholder="Status" style={{ width: 160 }} value={status} onChange={(v) => { setStatus(v); setPage(1); }}
          options={['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].map((s) => ({ value: s, label: s }))} />
      }>
        {list.error && !list.data
          ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
          : <LeaveTable data={list.data?.items} loading={list.isFetching} total={list.data?.total} page={page} onPage={setPage} onOpen={setOpenId} showEmployee />}
      </Card>
      {openId && <LeaveRequestDrawer id={openId} onClose={() => setOpenId(null)} />}
    </Space>
  );
}
