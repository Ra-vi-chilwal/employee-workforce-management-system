import { Tag, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import { Link } from 'react-router-dom';
import type { Department, OrgNode } from '../../types';

export function toTreeData(nodes: OrgNode[]): DataNode[] {
  return nodes.map((n) => ({
    key: `e${n.id}`,
    title: (
      <span>
        <Link to={`/employees/${n.id}`}>{n.name}</Link>{' '}
        <Typography.Text type="secondary">· {n.positionTitle ?? 'No position'} · {n.departmentName}</Typography.Text>
        {n.status !== 'ACTIVE' && <Tag style={{ marginLeft: 6 }}>{n.status}</Tag>}
      </span>
    ),
    children: toTreeData(n.children ?? []),
  }));
}

export function departmentTreeData(nodes: Department[], render: (d: Department) => React.ReactNode): DataNode[] {
  return nodes.map((d) => ({ key: d.id, title: render(d), children: departmentTreeData(d.children ?? [], render) }));
}
