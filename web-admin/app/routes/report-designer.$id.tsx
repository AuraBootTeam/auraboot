/**
 * Report Designer — edit existing report route
 * Lazy-loaded to reduce initial bundle size.
 */

import React, { Suspense } from 'react';
import { useNavigate, useParams } from 'react-router';
import { RouteLoadingFallback } from '~/ui/RouteLoadingFallback';

const ReportDesigner = React.lazy(() =>
  import('~/plugins/core-designer/components/report-designer').then((m) => ({
    default: m.ReportDesigner,
  })),
);

export default function ReportDesignerEditPage() {
  const navigate = useNavigate();
  const { id } = useParams();

  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <ReportDesigner
        reportId={id}
        onSaveComplete={(pid) => {
          if (pid !== id)
            navigate('/report-designer/' + encodeURIComponent(pid), { replace: true });
        }}
      />
    </Suspense>
  );
}
