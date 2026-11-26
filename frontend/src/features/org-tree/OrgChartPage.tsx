import { useState } from 'react';
import { Alert, Card, Space, Switch, Tree, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { orgApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { toTreeData } from './treeData';

const SCOPE_TEXT = {
  HR_ADMIN: 'The whole organization by reporting line.',
  MANAGER: 'You and everyone who reports to you, directly or indirectly.',
  EMPLOYEE: 'Your reporting line - your chain of managers.',
};

export function OrgChartPage() {
  const { user, hasRole } = useAuth();
  const [includeInactive, setIncludeInactive] = useState(false);
  const chart = useQuery({ queryKey: ['org-chart', includeInactive], queryFn: () => orgApi.chart(includeInactive) });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>Organization chart</Typography.Title>
      <Alert type="info" showIcon message={SCOPE_TEXT[user!.role]} />
      <Card extra={hasRole('HR_ADMIN') && (
        <Space>Show inactive <Switch size="small" checked={includeInactive} onChange={setIncludeInactive} /></Space>
      )}>
        <QueryState query={chart} isEmpty={(d) => !d.length}>
          {(nodes) => <Tree showLine defaultExpandAll treeData={toTreeData(nodes)} />}
        </QueryState>
      </Card>
    </Space>
  );
}
