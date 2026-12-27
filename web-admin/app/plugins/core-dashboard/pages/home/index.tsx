/**
 * Workbench Homepage — /home
 * Renders the user's personal workbench dashboard.
 */

import { HomeScope } from '../../widgets/workbench/HomeScope';
import { initialHome } from '~/shared/services/pageInitialization';
import { useHydrated } from '~/hooks/useHydrated';
import { useAuth } from '~/contexts/AuthContext';
import { ReportShelf } from './ReportShelf';
import React, { useEffect, useState, useCallback } from 'react';
import { getUserInfo, hasPermission } from '~/shared/services/userService';
import { getUserMenus } from '~/shared/services/menu';
import { roleLandingOptions } from '~/shared/services/roleLanding';
import { redirect, Link, useSearchParams, useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { DashboardViewer } from '~/plugins/core-dashboard/components/DashboardViewer';
import type { Dashboard } from '~/plugins/core-dashboard/types';
import { fetchResult, get } from '~/shared/services/http-client';
import {
  dashboardService,
  normalizeDashboard,
} from '~/plugins/core-dashboard/services/dashboardService';
import { useI18n } from '~/contexts/I18nContext';
import { useToastContext } from '~/contexts/ToastContext';
import { listInboxItems } from '~/shared/services/inboxService';
import { fetchRecentVisits } from '~/plugins/core-dashboard/widgets/workbench/useRecentVisits';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { useSmartText } from '~/utils/i18n';

export async function loader({ request, context }: LoaderFunctionArgs) {
  if (new URL(request.url).searchParams.get('workspace') === 'analysis')
    return { dashboard: null, loadError: null, accessDenied: false };
  const { permissions } = await getUserInfo(request, context, true);
  const mobileLogin = new URL(request.url).searchParams.get('mobileLogin') === '1';
  if (!hasPermission(permissions ?? undefined, 'dashboard.read')) {
    if (permissions) {
      const choices = roleLandingOptions(await getUserMenus(request), permissions.roles.map(role => role.code),
        code => hasPermission(permissions, code));
      if (choices.length === 1) throw redirect(choices[0].path);
      if (choices.length > 1 && choices.every(choice => choice.name?.trim())) {
        return { dashboard: null, loadError: null, accessDenied: false, choices };
      }
    }
    if (!mobileLogin) return { dashboard: null, loadError: null, accessDenied: true };
  }
  if (mobileLogin) throw redirect('/h5-scan');
  const home = await context?.get(initialHome);
  if (home) return { dashboard: normalizeDashboard(home.dashboard), widgets: home.widgets, loadError: null, accessDenied: false };
  const result = await fetchResult<Dashboard>('/api/dashboards/workbench', {}, request);
  return result.code === '0' && result.data
    ? { dashboard: normalizeDashboard(result.data), loadError: null, accessDenied: false }
    : {
        dashboard: null,
        loadError: result.message || 'Unable to load workbench',
        accessDenied: result.httpStatus === 403,
      };
}

function HydratedAnalysis() {
  const hydrated = useHydrated();
  if (!hydrated) return <div role="status">…</div>;
  return (
    <React.Suspense fallback={<div role="status">…</div>}>
      <AnalysisCenter />
    </React.Suspense>
  );
}

const AnalysisCenter = React.lazy(() => import('./AnalysisCenter'));
export default function WorkbenchPage() {
  const loaded = useLoaderData<typeof loader>();
  const widgets = loaded && 'widgets' in loaded ? loaded.widgets : undefined;
  const scope = React.useMemo(() => widgets ? { homeWidgets: widgets } : undefined, [widgets]);
  const [params] = useSearchParams();
  const { user, impersonation, hasPermission } = useAuth();
  const { locale, t } = useI18n();
  const data = useLoaderData<typeof loader>();
  if (data && 'choices' in data && data.choices) {
    const heading = locale.startsWith('zh') ? '选择作业入口' : 'Choose a workspace';
    return (
      <section className="mx-auto w-full max-w-3xl px-4 py-8">
        <h1 className="mb-5 text-xl font-semibold">{heading}</h1>
        <nav aria-label={heading} className="grid gap-3 sm:grid-cols-2">
          {data.choices.map(({ path, name, nameKey }) => (
            <Link
              key={path}
              to={path}
              className="flex min-h-16 items-center justify-between gap-3 rounded-xl border border-gray-200 p-4 font-medium hover:border-blue-500 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-gray-700"
            >
              {nameKey ? t(nameKey, undefined, name) : name}
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </nav>
      </section>
    );
  }
  if (params.get('workspace') === 'analysis')
    return <HydratedAnalysis />;
  const show =
    !!user &&
    !impersonation &&
    (hasPermission('report.definition.view') ||
      hasPermission('dashboard.read') ||
      hasPermission('report.analysis.explore'));
  return (
    <HomeScope.Provider value={scope}>
    <Workbench
      analysis={
        show ? (
          <Link
            data-testid="open-analysis-center"
            to="/home?workspace=analysis"
            className="inline-flex items-center rounded-md bg-blue-50 px-3 py-2 text-sm font-medium text-blue-800 hover:bg-blue-100"
          >
            {locale.startsWith('zh') ? '分析中心' : 'Analysis center'}
          </Link>
        ) : null
      }
    />
    </HomeScope.Provider>
  );
}
function LocalDateLabel({ locale }: { locale: string }) {
  const [todayLabel, setTodayLabel] = useState('');

  // The browser's calendar day may differ from the SSR host's. Both initial
  // renders omit the date; then show the user's local date after mounting.
  useEffect(() => {
    setTodayLabel(
      new Date().toLocaleDateString(locale || 'en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }),
    );
  }, [locale]);

  return todayLabel ? <>{todayLabel} · </> : null;
}

function Workbench({ analysis }: { analysis: React.ReactNode }) {
  const initialData = useLoaderData<typeof loader>();
  const { t, locale } = useI18n();
  const text = useSmartText();
  const accessDenied = initialData.accessDenied;
  const { showSuccessToast, showErrorToast } = useToastContext();
  const [retryDashboard, setDashboard] = useState<Dashboard | null | undefined>(undefined);
  const dashboard = retryDashboard === undefined ? initialData.dashboard : retryDashboard;
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(initialData.loadError);
  const loadWorkbench = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await dashboardService.getWorkbench();
      setDashboard(result ?? null);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load workbench';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Workbench snapshot export: multi-sheet XLSX with the widget inventory plus
  // the same live data the widgets render (stats, inbox, recent visits). Client
  // side by design — no backend export endpoint required.
  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.utils.book_new();
      let sheetCount = 0;
      const addSheet = (name: string, rows: Record<string, unknown>[]) => {
        if (!rows.length) return;
        const ws = XLSX.utils.json_to_sheet(rows);
        XLSX.utils.book_append_sheet(wb, ws, name.replace(/[\\/*?[\]:]/g, '_').slice(0, 31));
        sheetCount += 1;
      };

      // 1) widget inventory
      if (dashboard?.widgets?.length) {
        addSheet(
          'widgets',
          dashboard.widgets.map((w) => ({
            id: w.id,
            type: w.type,
            title: getLocalizedText(w.config?.title, locale, t) || w.id,
          })),
        );
      }

      // 2) workbench stats (same endpoint the stats widget uses)
      try {
        const result = await get<Record<string, unknown>>('/api/workbench/stats');
        const raw = (result.code === '0' && result.data ? result.data : {}) as Record<
          string,
          unknown
        >;
        const stats = (
          raw.stats && typeof raw.stats === 'object' && !('value' in (raw.stats as object))
            ? raw.stats
            : raw
        ) as Record<string, unknown>;
        addSheet(
          'stats',
          Object.entries(stats).map(([key, value]) => ({ key, value: String(value) })),
        );
      } catch (error) {
        // stats are optional for the export
        console.warn('[index] previously-silent catch', error);
      }

      // 3) inbox items
      try {
        const inbox = await listInboxItems({ pageSize: 50 });
        addSheet(
          'inbox',
          (inbox.records ?? []).map((item) => ({
            itemType: item.itemType,
            title: item.title,
            subtitle: item.subtitle ?? '',
            priority: item.priority,
            status: item.status,
          })),
        );
      } catch (error) {
        // inbox is optional for the export
        console.warn('[index] previously-silent catch', error);
      }

      // 4) recent visits
      try {
        const visits = await fetchRecentVisits(20);
        addSheet(
          'recent',
          visits.map((v) => ({
            title: v.title,
            path: v.path,
            visitedAt: v.visitedAt,
          })),
        );
      } catch (error) {
        // recent visits are optional for the export
        console.warn('[index] previously-silent catch', error);
      }

      if (sheetCount === 0) {
        showErrorToast(t('workbench.exportNoData', undefined, 'No data to export'));
        return;
      }

      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([wbout], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `workbench-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      showSuccessToast(
        t('workbench.exported', { count: sheetCount }, `Exported ${sheetCount} sheets`),
      );
    } catch {
      showErrorToast(t('workbench.exportFailed', undefined, 'Excel export failed'));
    } finally {
      setExporting(false);
    }
  }, [dashboard, locale, t, showSuccessToast, showErrorToast]);

  const headerBand = (
    <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight text-gray-900 dark:text-gray-100">
          {t('workbench.title', undefined, '工作台')}
        </h1>
        <div data-testid="workbench-subline" className="mt-1 text-[13px] text-gray-500">
          <LocalDateLabel locale={locale} />
          {t('workbench.subline', undefined, '概览')}
        </div>
      </div>
      {accessDenied ? (
        analysis
      ) : (
        <div className="flex flex-wrap gap-2">
          {analysis}
          <Link
            to="/home/settings"
            data-testid="workbench-open-in-dashboard"
            className="rounded-md border border-[#e3e8ee] bg-white px-3.5 py-2 text-[13px] font-medium text-gray-900 hover:border-[#cdd5df] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          >
            {t('workbench.openInDashboard', undefined, '在仪表盘中打开')}
          </Link>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            data-testid="workbench-export"
            className="rounded-md border border-[#e3e8ee] bg-white px-3.5 py-2 text-[13px] font-medium text-gray-900 hover:border-[#cdd5df] disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          >
            {exporting
              ? t('workbench.exporting', undefined, '导出中...')
              : t('workbench.export', undefined, '导出')}
          </button>
          <button
            type="button"
            className="rounded-lg bg-accent px-3.5 py-2 text-[13px] font-medium text-white hover:brightness-95"
          >
            + {t('workbench.new', undefined, '新建')}
          </button>
        </div>
      )}
    </header>
  );

  let body: React.ReactNode;
  if (accessDenied) {
    body = (
      <div
        role="status"
        className="rounded-[10px] border border-[#e3e8ee] bg-white px-6 py-8 dark:border-gray-700 dark:bg-gray-900"
      >
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          {text({
            zh: '当前账号未开通个人工作台',
            en: 'Your account does not have a personal workbench',
          })}
        </h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          {text({
            zh: '请从左侧菜单访问已授权的业务功能。如需个人工作台，请联系管理员。',
            en: 'Use the sidebar to open your permitted business features. Contact an administrator if you need a personal workbench.',
          })}
        </p>
      </div>
    );
  } else if (loading) {
    body = (
      <div className="flex h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#635bff] border-t-transparent" />
      </div>
    );
  } else if (error) {
    body = (
      <div className="flex h-[40vh] flex-col items-center justify-center gap-4 rounded-[10px] border border-[#e3e8ee] bg-white dark:border-gray-700 dark:bg-gray-900">
        <span className="text-lg text-gray-400">
          {t('workbench.loadFailed', undefined, '加载失败')}
        </span>
        <button
          type="button"
          onClick={loadWorkbench}
          className="rounded-md bg-[#635bff] px-4 py-2 text-sm text-white hover:bg-[#534eeb]"
        >
          {t('common.retry', undefined, '重试')}
        </button>
      </div>
    );
  } else if (!dashboard || !dashboard.widgets?.length) {
    body = (
      <div className="flex h-[40vh] flex-col items-center justify-center gap-3 rounded-[10px] border border-[#e3e8ee] bg-white dark:border-gray-700 dark:bg-gray-900">
        <span className="text-4xl" aria-hidden="true">
          &#127968;
        </span>
        <span className="text-[15px] text-gray-500">
          {t('workbench.empty', undefined, '工作台尚未配置')}
        </span>
      </div>
    );
  } else {
    body = (
      <DashboardViewer
        widgets={dashboard.widgets}
        layoutConfig={dashboard.layoutConfig}
        title="workbench"
        hideWidgetActions
      />
    );
  }

  return (
    <div className="min-h-full bg-[#fafbfc] px-8 py-6 dark:bg-gray-900">
      {headerBand}
      {!accessDenied && <ReportShelf />}
      {body}
    </div>
  );
}
