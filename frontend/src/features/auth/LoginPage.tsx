import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { LockOutlined, MailOutlined } from '@ant-design/icons';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../../utils/errors';

const DEMO_USERS = [
  ['HR Administrator', 'priya.sharma@ewms.local'],
  ['Manager (senior)', 'arjun.mehta@ewms.local'],
  ['Manager', 'vikram.rao@ewms.local'],
  ['Employee', 'ananya.iyer@ewms.local'],
];

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  if (user) return <Navigate to="/" replace />;

  const onFinish = async (v: { email: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    try {
      await login(v.email, v.password);
      navigate((location.state as any)?.from ?? '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#f5f7fa', padding: 16 }}>
      <Card style={{ width: '100%', maxWidth: 400 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>Workforce Management</Typography.Title>
        <Typography.Paragraph type="secondary">Sign in with your work email.</Typography.Paragraph>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
        <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
            <Input prefix={<MailOutlined />} autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
            <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>Sign in</Button>
        </Form>
        <Typography.Paragraph type="secondary" style={{ marginTop: 16, marginBottom: 4, fontSize: 12 }}>
          Demo accounts (password = SEED_USER_PASSWORD):
        </Typography.Paragraph>
        {DEMO_USERS.map(([label, email]) => (
          <Button key={email} size="small" type="link" style={{ paddingInline: 0, display: 'block' }} onClick={() => form.setFieldValue('email', email)}>
            {label}: {email}
          </Button>
        ))}
      </Card>
    </div>
  );
}
