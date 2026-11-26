import { useState } from 'react';
import { Alert, App, Button, Card, Col, Drawer, Progress, Row, Segmented, Space, Statistic, Table, Tag, Typography, Upload } from 'antd';
import { DownloadOutlined, InboxOutlined } from '@ant-design/icons';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { downloadFile } from '../../api/client';
import { importsApi } from '../../api/endpoints';
import { ErrorState, QueryState } from '../../components/feedback/PageState';
import { errorMessage, statusColor } from '../../utils/errors';
import type { ImportJob } from '../../types';

const MAX_MB = 10;
const isActive = (j: ImportJob) => j.status === 'QUEUED' || j.status === 'PROCESSING';

export function ImportsPage() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [openJob, setOpenJob] = useState<string | null>(null);

  const jobs = useQuery({
    queryKey: ['imports', page],
    queryFn: () => importsApi.list({ page, pageSize: 10 }),
    placeholderData: keepPreviousData,
    // Poll while any job is still queued/processing; stop once everything has finished.
    refetchInterval: (q) => (q.state.data?.items.some(isActive) ? 1500 : false),
  });

  const upload = useMutation({
    mutationFn: (file: File) => importsApi.upload(file, setUploadPct),
    onSuccess: (job) => {
      message.success(`${job.fileName} uploaded - processing in the background`);
      setPage(1);
      qc.invalidateQueries({ queryKey: ['imports'] });
    },
    onError: (err) => message.error(errorMessage(err)),
    onSettled: () => setUploadPct(null),
  });

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>Bulk employee import</Typography.Title>
        <Button icon={<DownloadOutlined />} onClick={() => downloadFile('/imports/template', 'employee_import_template.csv').catch((e) => message.error(errorMessage(e)))}>
          Download template
        </Button>
      </Space>
      <Card>
        <Upload.Dragger
          accept=".csv,.xlsx"
          multiple={false}
          showUploadList={false}
          disabled={upload.isPending}
          beforeUpload={(file) => {
            const ext = file.name.toLowerCase().split('.').pop();
            if (ext !== 'csv' && ext !== 'xlsx') { message.error('Only .csv or .xlsx files are supported'); return Upload.LIST_IGNORE; }
            if (file.size > MAX_MB * 1024 * 1024) { message.error(`File is larger than ${MAX_MB} MB`); return Upload.LIST_IGNORE; }
            upload.mutate(file);
            return false;
          }}
        >
          <p className="ant-upload-drag-icon"><InboxOutlined /></p>
          <p className="ant-upload-text">Click or drag a CSV / Excel file here</p>
          <p className="ant-upload-hint">
            Columns: employee_id, first_name, last_name, email, date_of_joining (YYYY-MM-DD or DD-MM-YYYY), department_code, position_code,
            manager_employee_id, employment_status. Max {MAX_MB} MB. Rows already imported are skipped, so re-uploading is safe.
          </p>
        </Upload.Dragger>
        {uploadPct !== null && <Progress percent={uploadPct} size="small" status="active" style={{ marginTop: 12 }} />}
      </Card>
      <Card title="Import jobs">
        {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={() => jobs.refetch()} /> : (
          <Table<ImportJob>
            rowKey="id"
            size="small"
            scroll={{ x: 900 }}
            loading={jobs.isLoading}
            dataSource={jobs.data?.items}
            locale={{ emptyText: 'No imports yet. Upload a file to start.' }}
            pagination={{ current: page, pageSize: 10, total: jobs.data?.total ?? 0, onChange: setPage }}
            columns={[
              { title: 'File', dataIndex: 'fileName' },
              { title: 'Uploaded', render: (_, j) => `${new Date(j.createdAt).toLocaleString()} by ${j.uploadedBy}` },
              { title: 'Status', render: (_, j) => <Tag color={statusColor[j.status]}>{j.status.replace(/_/g, ' ')}</Tag> },
              {
                title: 'Progress', width: 180,
                render: (_, j) => <Progress size="small" percent={j.progressPercent} status={j.status === 'FAILED' ? 'exception' : isActive(j) ? 'active' : undefined} />,
              },
              { title: 'Total', dataIndex: 'totalRows', width: 70 },
              { title: 'Imported', dataIndex: 'successRows', width: 80, render: (v) => <Typography.Text type="success">{v}</Typography.Text> },
              { title: 'Failed', dataIndex: 'failedRows', width: 70, render: (v) => <Typography.Text type={v ? 'danger' : undefined}>{v}</Typography.Text> },
              { title: 'Skipped', dataIndex: 'skippedRows', width: 75 },
              { title: '', width: 90, render: (_, j) => <Button size="small" onClick={() => setOpenJob(j.id)}>Details</Button> },
            ]}
          />
        )}
      </Card>
      {openJob && <JobDrawer id={openJob} onClose={() => setOpenJob(null)} />}
    </Space>
  );
}

function JobDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { message } = App.useApp();
  const [outcome, setOutcome] = useState<'FAILED' | 'SKIPPED'>('FAILED');
  const [page, setPage] = useState(1);
  const job = useQuery({
    queryKey: ['import', id],
    queryFn: () => importsApi.get(id),
    refetchInterval: (q) => (q.state.data && isActive(q.state.data) ? 1000 : false),
  });
  const rows = useQuery({
    queryKey: ['import-rows', id, outcome, page, job.data?.processedRows],
    queryFn: () => importsApi.rows(id, { outcome, page, pageSize: 20 }),
    placeholderData: keepPreviousData,
  });

  return (
    <Drawer open width={900} title="Import details" onClose={onClose}>
      <QueryState query={job}>
        {(j) => (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Space wrap>
              <Typography.Text strong>{j.fileName}</Typography.Text>
              <Tag color={statusColor[j.status]}>{j.status.replace(/_/g, ' ')}</Tag>
            </Space>
            {j.errorMessage && <Alert type="error" showIcon message={j.errorMessage} />}
            <Progress percent={j.progressPercent} status={j.status === 'FAILED' ? 'exception' : isActive(j) ? 'active' : undefined} />
            <Row gutter={16}>
              <Col span={6}><Statistic title="Total rows" value={j.totalRows} /></Col>
              <Col span={6}><Statistic title="Imported" value={j.successRows} valueStyle={{ color: '#389e0d' }} /></Col>
              <Col span={6}><Statistic title="Failed" value={j.failedRows} valueStyle={{ color: j.failedRows ? '#cf1322' : undefined }} /></Col>
              <Col span={6}><Statistic title="Skipped (already exist)" value={j.skippedRows} /></Col>
            </Row>
            <Space wrap>
              <Segmented value={outcome} onChange={(v) => { setOutcome(v as any); setPage(1); }} options={[{ value: 'FAILED', label: 'Failed rows' }, { value: 'SKIPPED', label: 'Skipped rows' }]} />
              <Button icon={<DownloadOutlined />} disabled={!j.failedRows}
                onClick={() => downloadFile(`/imports/${id}/failed-rows.csv`, 'failed_rows.csv').catch((e) => message.error(errorMessage(e)))}>
                Download failed rows (CSV)
              </Button>
            </Space>
            <Typography.Text type="secondary">
              Fix the rows in the downloaded file and upload it again - the extra columns are ignored and rows that were already imported are skipped.
            </Typography.Text>
            <Table
              rowKey="rowNumber"
              size="small"
              scroll={{ x: 800 }}
              loading={rows.isFetching}
              dataSource={rows.data?.items}
              locale={{ emptyText: outcome === 'FAILED' ? 'No failed rows' : 'No skipped rows' }}
              pagination={{ current: page, pageSize: 20, total: rows.data?.total ?? 0, onChange: setPage }}
              columns={[
                { title: 'Row', dataIndex: 'rowNumber', width: 60 },
                { title: 'employee_id', render: (_, r) => r.data.employee_id },
                { title: 'email', render: (_, r) => r.data.email },
                { title: 'Reason', dataIndex: 'errors', render: (v) => <Typography.Text type={outcome === 'FAILED' ? 'danger' : 'secondary'}>{v}</Typography.Text> },
              ]}
            />
          </Space>
        )}
      </QueryState>
    </Drawer>
  );
}
