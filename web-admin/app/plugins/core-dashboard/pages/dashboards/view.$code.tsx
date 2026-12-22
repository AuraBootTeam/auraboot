/**
 * Generic Dashboard Viewer Page
 *
 * Loads a dashboard instance by code from the URL and renders it in read-only mode.
 * Route: /dashboards/view/:code
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useSearchParams, Link } from 'react-router';
import {
  ArrowPathIcon,
  PencilSquareIcon,
  ArrowLeftIcon,
  ChartBarSquareIcon,
} from '@heroicons/react/24/outline';
import { ExportPdfButton } from '~/framework/smart/components/data-tools/ExportPdfButton';
import { useToastContext } from '~/contexts/ToastContext';
import { useI18n } from '~/contexts/I18nContext';
import { useAuth, usePermissions } from '~/contexts/AuthContext';
import { restorePlayback, type Playback } from '~/plugins/core-dashboard/screen/playback';
import { ScreenLaunch } from '~/plugins/core-dashboard/screen/ScreenLaunch';
import { DashboardViewer } from '~/plugins/core-dashboard/components/DashboardViewer';
import { dashboardService } from '~/plugins/core-dashboard/services/dashboardService';
import { resolveDashboardRuntimeValue } from '~/plugins/core-dashboard/utils/drillDownNavigation';
import type { Dashboard } from '~/plugins/core-dashboard/types';

import { ReaderAccess } from '~/plugins/core-designer/components/report-designer/contract/ReaderAccess';
export default function DashboardViewByCode() {
  const { code } = useParams<{ code: string }>();
  const { user, impersonation } = useAuth();
  const [query] = useSearchParams();
  const recordPid = query.get('recordPid');
  const scope = JSON.stringify([
    user?.tenantId,
    user?.pid ?? user?.id,
    !!impersonation,
    code,
    recordPid,
  ]);
  const playback = useMemo<Playback>(() => ({ scope }), [scope]);
  return (
    <ReaderAccess
      key={scope}
      probe={async (signal) => {
        if (!code) return false;
        const update = playback.update;
        const latest = await dashboardService.findByCode(code, signal);
        if (signal.aborted || latest?.code !== code) return false;
        update?.({
          ...latest,
          widgets: resolveDashboardRuntimeValue(latest.widgets, { recordPid }),
        });
        return true;
      }}
    >
      <DashboardContent playback={playback} />
    </ReaderAccess>
  );
}
function DashboardContent({ playback }: { playback: Playback }) {
  const { showSuccessToast } = useToastContext();
  const { locale, t } = useI18n();
  const { hasPermission } = usePermissions();
  const { code } = useParams<{ code: string }>();
  const [searchParams] = useSearchParams();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const dashboardRef = useRef<HTMLDivElement>(null);
  const recordPid = searchParams.get('recordPid');
  const runtimeWidgets = useMemo(
    () => resolveDashboardRuntimeValue(dashboard?.widgets ?? [], { recordPid }),
    [dashboard?.widgets, recordPid],
  );
  const dashboardTitle = useMemo(() => {
    const value = dashboard?.title || code || '';
    return value.startsWith('$i18n:') ? t(value.slice(6)) : value;
  }, [code, dashboard?.title, t]);
  const dashboardDescription = useMemo(() => {
    const value = dashboard?.description || '';
    return value.startsWith('$i18n:') ? t(value.slice(6)) : value;
  }, [dashboard?.description, t]);
  const l = useCallback((zh: string, en: string) => (locale === 'zh-CN' ? zh : en), [locale]);

  const loadDashboard = useCallback(async () => {
    if (!code) return;
    setLoading(true);
    setError(null);
    try {
      const data = await dashboardService.findByCode(code);
      if (data.pid && !playback.pid)
        Object.assign(playback, restorePlayback(playback.scope, data.pid));
      setDashboard(data);
    } catch (err) {
      setDashboard(null);
      setError(`${l('未找到仪表盘', 'Dashboard not found')}: ${code}`);
    } finally {
      setLoading(false);
    }
  }, [code, l, playback]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleRefresh = useCallback(async () => {
    await loadDashboard();
    showSuccessToast(l('数据已刷新', 'Data refreshed'));
  }, [loadDashboard, l, showSuccessToast]);

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-gray-200 bg-white px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-6">
        <div className="flex min-w-0 flex-1 items-start">
          <Link
            to="/dashboards"
            aria-label={l('返回仪表盘列表', 'Back to dashboards')}
            className="mt-1 mr-3 shrink-0 text-gray-400 hover:text-gray-600"
          >
            <ArrowLeftIcon className="h-5 w-5" />
          </Link>
          <ChartBarSquareIcon className="mr-3 h-7 w-7 shrink-0 text-blue-600" />
          <div className="min-w-0">
            <h1 className="text-xl font-semibold break-words text-gray-900">{dashboardTitle}</h1>
            {dashboardDescription && (
              <p
                data-testid="dashboard-description"
                className="mt-1 text-sm leading-relaxed break-words text-gray-500"
              >
                {dashboardDescription}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex shrink-0 items-center rounded-md bg-gray-100 px-3 py-1.5 text-sm whitespace-nowrap text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-50"
          >
            <ArrowPathIcon className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {l('刷新', 'Refresh')}
          </button>
          {dashboard && (
            <ExportPdfButton
              targetRef={dashboardRef}
              fileName={dashboardTitle || 'dashboard'}
              orientation="landscape"
            />
          )}
          {dashboard && (
            <ScreenLaunch
              playback={playback}
              board={{ ...dashboard, widgets: runtimeWidgets }}
              saved={(next) => setDashboard({ ...dashboard, layoutConfig: next.layoutConfig })}
            />
          )}
          {dashboard?.pid && hasPermission('dashboard.update') && (
            <Link
              to={`/dashboard-designer/${dashboard.pid}`}
              className="inline-flex shrink-0 items-center rounded-md bg-blue-600 px-3 py-1.5 text-sm whitespace-nowrap text-white transition-colors hover:bg-blue-700"
            >
              <PencilSquareIcon className="mr-1.5 h-4 w-4" />
              {l('编辑', 'Edit')}
            </Link>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {loading && (
          <div className="flex h-64 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-blue-600" />
            <span className="ml-3 text-gray-500">{l('加载中...', 'Loading...')}</span>
          </div>
        )}

        {!loading && error && (
          <div className="flex h-64 flex-col items-center justify-center text-red-500">
            <p>{error}</p>
            <button onClick={handleRefresh} className="mt-3 text-sm text-blue-600 hover:underline">
              {l('重试', 'Retry')}
            </button>
          </div>
        )}

        {!loading && !error && dashboard && (
          <div ref={dashboardRef}>
            <DashboardViewer
              dashboardPid={dashboard.extension?.analyticsOrigin ? dashboard.pid : undefined}
              widgets={runtimeWidgets}
              layoutConfig={dashboard.layoutConfig || { columns: 12, rowHeight: 80, gap: 16 }}
              title={dashboardTitle}
              hideWidgetActions
              className="min-h-[calc(100vh-140px)]"
            />
          </div>
        )}

        {!loading && !error && !dashboard && (
          <div className="flex h-64 flex-col items-center justify-center text-gray-400">
            <ChartBarSquareIcon className="mb-4 h-16 w-16 text-gray-300" />
            <p className="text-lg font-medium text-gray-500">
              {l('未找到仪表盘', 'Dashboard not found')}
            </p>
            <p className="mt-1 text-sm">
              {l('没有找到编码为', 'No dashboard with code')}{' '}
              <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
                {code}
              </code>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
