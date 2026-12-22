/**
 * Report Designer — new report route
 * Lazy-loaded to reduce initial bundle size (~142KB).
 */

import React, { Suspense, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useHydrated } from '~/hooks/useHydrated';
import { RouteLoadingFallback } from '~/ui/RouteLoadingFallback';

const ReportDesigner = React.lazy(() =>
  import('~/plugins/core-designer/components/report-designer').then((m) => ({
    default: m.ReportDesigner,
  })),
);

export default function ReportDesignerPage() {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const openSavedReport = useCallback(
    (pid: string) => {
      navigate(`/report-designer/${encodeURIComponent(pid)}`, { replace: true });
    },
    [navigate],
  );
  // The server cannot bind controlled inputs before the admin shell mounts.
  if (!hydrated) return <RouteLoadingFallback />;
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <ReportDesigner
        tasks={params.get('workspace') === 'tasks'}
        datasetCode={params.get('dataset') ?? undefined}
        datasets={params.get('workspace') === 'datasets'}
        onSaveComplete={openSavedReport}
      />
    </Suspense>
  );
}
