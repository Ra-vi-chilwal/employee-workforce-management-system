import { Card, Col, Descriptions, Row, Space, Table, Tabs, Tag, Timeline, Tree, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { employeesApi, leaveApi } from '../../api/endpoints';
import { QueryState } from '../../components/feedback/PageState';
import { useAuth } from '../../auth/AuthContext';
import { roleLabel, statusColor } from '../../utils/errors';
import { toTreeData } from '../org-tree/treeData';

export function EmployeeDetailPage() {
  const id = Number(useParams().id);
  const { user, hasRole } = useAuth();
  const isHr = hasRole('HR_ADMIN');
  const emp = useQuery({ queryKey: ['employee', id], queryFn: () => employeesApi.get(id) });
  const canSeeTeam = isHr || hasRole('MANAGER') || user?.employeeId === id;
  const tree = useQuery({ queryKey: ['reporting-tree', id], queryFn: () => employeesApi.reportingTree(id), enabled: canSeeTeam && !!emp.data });
  const positions = useQuery({ queryKey: ['positions-of', id], queryFn: () => employeesApi.positions(id), enabled: !!emp.data });
  const balances = useQuery({ queryKey: ['balances', id], queryFn: () => leaveApi.balances({ employeeId: id }), enabled: !!emp.data });
  const audit = useQuery({ queryKey: ['audit', id], queryFn: () => employeesApi.audit(id), enabled: isHr && !!emp.data });

  return (
    <QueryState query={emp}>
      {(e) => (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {e.firstName} {e.lastName} <Tag color={statusColor[e.employmentStatus]}>{e.employmentStatus}</Tag>
          </Typography.Title>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={14}>
              <Card title="Profile">
                <Descriptions column={{ xs: 1, sm: 2 }} size="small" bordered>
                  <Descriptions.Item label="Employee ID">{e.employeeCode}</Descriptions.Item>
                  <Descriptions.Item label="Email">{e.email}</Descriptions.Item>
                  <Descriptions.Item label="Department">{e.department.name}</Descriptions.Item>
                  <Descriptions.Item label="Position">{e.position?.title ?? '-'}</Descriptions.Item>
                  <Descriptions.Item label="Manager">{e.manager?.name ?? '-'}</Descriptions.Item>
                  <Descriptions.Item label="Joined">{e.dateOfJoining}</Descriptions.Item>
                  <Descriptions.Item label="Phone">{e.phone ?? '-'}</Descriptions.Item>
                  <Descriptions.Item label="Role">{e.role ? roleLabel[e.role] : 'No login'}</Descriptions.Item>
                  {'homeAddress' in e ? (
                    <Descriptions.Item label="Home address" span={2}>{e.homeAddress ?? '-'}</Descriptions.Item>
                  ) : (
                    <Descriptions.Item label="Personal details" span={2}>
                      <Typography.Text type="secondary">Restricted - not visible to managers</Typography.Text>
                    </Descriptions.Item>
                  )}
                </Descriptions>
              </Card>
            </Col>
            <Col xs={24} lg={10}>
              <Card title="Leave balance (this year)">
                <QueryState query={balances}>
                  {(b) => (
                    <Table size="small" rowKey="leaveTypeId" pagination={false} dataSource={b.balances}
                      columns={[{ title: 'Type', dataIndex: 'name' }, { title: 'Available', dataIndex: 'available' }, { title: 'Used', dataIndex: 'used' }, { title: 'Pending', dataIndex: 'pending' }]} />
                  )}
                </QueryState>
              </Card>
            </Col>
          </Row>
          <Card>
            <Tabs
              items={[
                {
                  key: 'team', label: 'Reporting tree', disabled: !canSeeTeam,
                  children: (
                    <QueryState query={tree} isEmpty={(t) => !t.children.length} empty={<Typography.Text type="secondary">No direct or indirect reports.</Typography.Text>}>
                      {(t) => <Tree defaultExpandAll showLine treeData={toTreeData([t])} />}
                    </QueryState>
                  ),
                },
                {
                  key: 'positions', label: 'Position history',
                  children: (
                    <QueryState query={positions}>
                      {(rows) => (
                        <Table size="small" rowKey="id" pagination={false} dataSource={rows} locale={{ emptyText: 'No assignments' }}
                          columns={[
                            { title: 'Position', render: (_, r) => `${r.position.title} (${r.position.code})` },
                            { title: 'From', dataIndex: 'startDate' },
                            { title: 'To', render: (_, r) => r.endDate ?? <Tag color="green">Current</Tag> },
                            { title: 'Note', dataIndex: 'endReason' },
                            { title: 'Assigned by', dataIndex: 'assignedBy' },
                          ]} />
                      )}
                    </QueryState>
                  ),
                },
                ...(isHr ? [{
                  key: 'audit', label: 'Audit trail',
                  children: (
                    <QueryState query={audit} isEmpty={(a) => !a.length}>
                      {(rows) => (
                        <Timeline items={rows.map((r) => ({
                          children: (
                            <>
                              <Typography.Text strong>{r.action}</Typography.Text>{' '}
                              <Typography.Text type="secondary">by {r.actor ?? 'system'} · {new Date(r.at).toLocaleString()}</Typography.Text>
                              <pre style={{ fontSize: 12, margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{JSON.stringify(r.changes)}</pre>
                            </>
                          ),
                        }))} />
                      )}
                    </QueryState>
                  ),
                }] : []),
              ]}
            />
          </Card>
        </Space>
      )}
    </QueryState>
  );
}
