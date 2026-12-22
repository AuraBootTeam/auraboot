import { Suspense } from 'react';
import { useDashboardStore } from '../store/useDashboardStore';
import { ScreenStudio } from '../screen/ScreenLaunch';

export function BigScreenMode({
  dashboardId,
  onExit,
}: {
  dashboardId: string;
  onExit: () => void;
}) {
  const { dashboard, widgets, layoutConfig, updateLayoutConfig } = useDashboardStore();
  if (!dashboard || dashboard.pid !== dashboardId) return null;
  return (
    <Suspense fallback={null}>
      <ScreenStudio
        board={{ ...dashboard, widgets, layoutConfig }}
        exit={onExit}
        applyToDraft
        save={async (screen) => updateLayoutConfig({ screen })}
      />
    </Suspense>
  );
}
export default BigScreenMode;
