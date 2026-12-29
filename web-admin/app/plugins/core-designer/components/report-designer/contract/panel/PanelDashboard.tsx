import { useEffect, useState } from 'react';
import { ScreenLaunch } from '~/plugins/core-dashboard/screen/ScreenLaunch';
import { DashboardViewer } from '~/plugins/core-dashboard/components/DashboardViewer';
import { dashboardService } from '~/plugins/core-dashboard/services/dashboardService';
import type { Dashboard } from '~/plugins/core-dashboard/types';
import type { PanelDashboard } from '../report';
import type { Value } from './engine';
import { useLabel } from '../grid/GridSetup';
export default function BoundDashboard({
  binding,
  value,
  multiple,
  emit,
}: {
  binding: PanelDashboard;
  value?: Value;
  multiple?: string[];
  emit: (v: string, keys?: string[]) => void;
}) {
  const t = useLabel();
  const [dash, set] = useState<Dashboard | null>();
  useEffect(() => {
    let live = true;
    set(undefined);
    dashboardService
      .findByPid(binding.pid)
      .then((d) => {
        if (live) set(d.status === 'published' ? d : null);
      })
      .catch(() => {
        if (live) set(null);
      });
    return () => {
      live = false;
    };
  }, [binding.pid]);
  if (!dash || dash.pid !== binding.pid)
    return (
      <p>
        {dash === null
          ? t('仪表盘未发布或无权访问', 'Dashboard unavailable')
          : t('正在加载仪表盘…', 'Loading dashboard…')}
      </p>
    );
  const filter =
    dash.widgets.length === 1 && dash.widgets[0].type === 'smart-filter-bar'
      ? dash.widgets[0]
      : undefined;
  return (
    <div data-testid="linked-dashboard" className={filter ? 'reader-linked-filter' : undefined}>
      <h4 className="font-medium">{dash.title}</h4>
      <ScreenLaunch
        board={dash}
        link={{
          group: binding.group,
          field: binding.field,
          multiple,
          value: typeof value === 'string' ? value : '',
          emit,
        }}
      />
      <DashboardViewer
        surface={filter ? (render) => render(filter) : undefined}
        hideWidgetActions
        dashboardPid={binding.pid}
        widgets={dash.widgets}
        layoutConfig={{ ...dash.layoutConfig, gap: dash.layoutConfig.gap ?? 12 }}
        reportLink={{
          group: binding.group,
          multiple,
          field: binding.field,
          value: typeof value === 'string' ? value : '',
          emit,
        }}
      />
    </div>
  );
}
