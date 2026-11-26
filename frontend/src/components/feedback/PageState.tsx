import type { ReactNode } from 'react';
import { Button, Empty, Result, Spin } from 'antd';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';

export function FullPageLoading() {
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
      <Spin size="large" />
    </div>
  );
}

export function Forbidden({ message }: { message?: string }) {
  return (
    <Result
      status="403"
      title="Not allowed"
      subTitle={message ?? 'Your role does not have access to this page.'}
      extra={<Link to="/"><Button type="primary">Go home</Button></Link>}
    />
  );
}

export function NotFoundPage() {
  return <Result status="404" title="Page not found" extra={<Link to="/"><Button type="primary">Go home</Button></Link>} />;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (error instanceof ApiError && error.status === 403) return <Forbidden message={error.message} />;
  if (error instanceof ApiError && error.status === 404) return <Result status="404" title="Not found" subTitle={error.message} />;
  return (
    <Result
      status="error"
      title="Something went wrong"
      subTitle={error instanceof Error ? error.message : 'Unexpected error'}
      extra={onRetry && <Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** Renders loading / error / empty / content consistently for a query. */
export function QueryState<T>({
  query, empty, isEmpty, children,
}: {
  query: { isLoading: boolean; error: unknown; data: T | undefined; refetch: () => unknown };
  empty?: ReactNode;
  isEmpty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.isLoading) return <FullPageLoading />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (query.data === undefined) return null;
  if (isEmpty?.(query.data)) return <>{empty ?? <Empty />}</>;
  return <>{children(query.data)}</>;
}
