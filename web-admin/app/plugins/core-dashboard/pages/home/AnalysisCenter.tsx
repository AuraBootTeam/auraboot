import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChartColumn,
  Database,
  FilePenLine,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import { useAuth } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { TaskCenter } from '~/plugins/core-designer/components/report-designer/contract/TaskCenter';
import { PortalAdmin } from '~/plugins/core-designer/components/report-designer/contract/Portal';
import { Operations } from '~/plugins/core-designer/components/report-designer/contract/Operations';
import {
  assetKey,
  loadCatalog,
  selectAssets,
  toggleFavorite,
  type Access,
  type Section,
  type Asset,
} from './analysisCatalog';

const Explore = lazy(() => import('./Explore'));
const home = '/home?workspace=analysis';
const button =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm hover:bg-slate-50 disabled:opacity-50';
const icons = { report: BookOpen, dashboard: ChartColumn, design: FilePenLine, dataset: Database };
const accents = {
  report: 'bg-blue-50 text-blue-700',
  dashboard: 'bg-teal-50 text-teal-700',
  design: 'bg-violet-50 text-violet-700',
  dataset: 'bg-amber-50 text-amber-800',
};

export default function AnalysisCenter() {
  const { user, impersonation, hasPermission } = useAuth();
  const { locale, t } = useI18n();
  const label = (zh: string, en: string) => (locale.startsWith('zh') ? zh : en);
  const { hash } = useLocation();
  const active = !!user && !impersonation;
  const reports = active && hasPermission('report.definition.view');
  const boards = active && hasPermission('dashboard.read');
  const manage = reports && hasPermission('report.definition.manage');
  const access = { reports, boards, manage };
  const tabs: Partial<Record<Section, string>> = {};
  if (reports || boards) {
    tabs.all = label('全部资产', 'Assets');
    tabs.favorite = label('我的收藏', 'Favorites');
    if (reports) tabs.views = label('只读分析', 'Published analyses');
    if (reports) tabs.recent = label('最近报表', 'Recent reports');
    if (manage) tabs.dataset = label('共享数据集', 'Shared datasets');
    if (manage) tabs.explore = label('自助分析', 'Explore');
    if (reports) tabs.tasks = label('任务与订阅', 'Jobs and subscriptions');
    if (manage) tabs.manage = label('管理', 'Administration');
  }
  const section = (hash.slice(1) || 'all') as Section;
  const allowed = Object.hasOwn(tabs, section);
  const scope = JSON.stringify([user?.tenantId, user?.pid ?? user?.id, access, section]);
  return (
    <main
      data-testid="analysis-center"
      className="min-h-full bg-slate-50 px-4 py-6 text-slate-900 sm:px-8"
    >
      <div className="mx-auto max-w-6xl space-y-5">
        <Link
          className="inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"
          to="/home"
        >
          <ArrowLeft size={15} />
          {label('工作台', 'Workbench')}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">{label('分析中心', 'Analysis center')}</h1>
          <div className="flex flex-wrap gap-2">
            {boards && (
              <Link className={button} to="/dashboards">
                {label('看板', 'Dashboards')}
                <ArrowUpRight size={15} />
              </Link>
            )}
            {reports && (
              <Link className={button} to="/report-designer">
                {label('报表目录', 'Report library')}
                <ArrowUpRight size={15} />
              </Link>
            )}
            {manage && (
              <Link
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-700 px-4 text-sm text-white hover:bg-blue-800"
                to="/report-designer?workspace=datasets"
              >
                <Database size={16} />
                {label('数据集设计器', 'Dataset designer')}
              </Link>
            )}
          </div>
        </div>
        <nav className="flex flex-wrap gap-x-5 border-b border-slate-200 text-sm">
          {Object.entries(tabs).map(([key, name]) => (
            <Link
              key={key}
              data-testid={'center-' + key}
              aria-current={section === key ? 'page' : undefined}
              className="border-b-2 border-transparent py-3 font-medium text-slate-600 hover:text-blue-700 aria-[current=page]:border-blue-600 aria-[current=page]:text-blue-700"
              to={home + '#' + key}
            >
              {name}
            </Link>
          ))}
        </nav>
        {!allowed ? (
          <p role="alert">
            {label(
              '此栏目不可用，请核对访问权限。',
              'Section unavailable. Check your permissions.',
            )}
          </p>
        ) : section === 'explore' ? (
          <Suspense fallback={<p>{label('加载中…', 'Loading…')}</p>}>
            <Explore key={scope} />
          </Suspense>
        ) : section === 'tasks' ? (
          <TaskCenter key={scope} initiallyOpen />
        ) : section === 'manage' ? (
          <div key={scope} className="space-y-4">
            <PortalAdmin />
            <Operations />
          </div>
        ) : (
          <Catalog
            key={scope}
            access={access}
            section={section}
            label={label}
            translate={(key) => t(key)}
          />
        )}
      </div>
    </main>
  );
}

function Catalog({
  access,
  section,
  label: l,
  translate,
}: {
  access: Access;
  section: Section;
  label: (zh: string, en: string) => string;
  translate: (key: string) => string;
}) {
  const [data, set] = useState<Awaited<ReturnType<typeof loadCatalog>>>();
  const [nonce, reload] = useState(0);
  const [query, search] = useState('');
  const [kind, filter] = useState('');
  const [limit, more] = useState(24);
  const [saving, save] = useState(false);
  const [failed, warn] = useState(false);
  const write = useRef<AbortController | null>(null);
  const { boards, reports, manage } = access;
  const resources = section === 'dataset';
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    let controller: AbortController | undefined;
    let deadline: number | undefined;
    const refresh = (quiet = false) => {
      window.clearTimeout(deadline);
      controller?.abort();
      if (!quiet || document.hidden || !navigator.onLine) set(undefined);
      if (document.hidden || !navigator.onLine) return;
      controller = new AbortController();
      const { signal } = controller;
      if (quiet)
        deadline = window.setTimeout(() => {
          controller?.abort();
          set(undefined);
          warn(true);
        }, 3500);
      void loadCatalog(
        {
          boards: boards && !resources && section !== 'views' && section !== 'recent',
          reports: reports && !resources,
          manage: manage && (resources || section === 'all'),
        },
        signal,
        resources,
      )
        .then((result) => {
          if (!signal.aborted) {
            window.clearTimeout(deadline);
            set(result);
            warn(false);
          }
        })
        .catch(() => {
          if (!signal.aborted) {
            set(undefined);
            warn(true);
          }
        });
    };
    const reset = () => refresh();
    const timer = window.setInterval(() => refresh(true), 5000);
    refresh();
    window.addEventListener('offline', reset);
    window.addEventListener('online', reset);
    window.addEventListener('focus', reset);
    window.addEventListener('pageshow', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      controller?.abort();
      window.clearTimeout(deadline);
      window.clearInterval(timer);
      window.removeEventListener('offline', reset);
      window.removeEventListener('online', reset);
      window.removeEventListener('focus', reset);
      window.removeEventListener('pageshow', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [boards, reports, manage, resources, section, nonce]);
  async function star(row: Asset) {
    if (write.current) return;
    const controller = new AbortController();
    write.current = controller;
    save(true);
    warn(false);
    try {
      await toggleFavorite(row, controller.signal);
    } catch {
      if (!controller.signal.aborted) warn(true);
    } finally {
      if (!controller.signal.aborted) {
        save(false);
        reload((n) => n + 1);
      }
      write.current = null;
    }
  }
  const names = {
    report: l('已发布报表', 'Published reports'),
    dashboard: l('看板', 'Dashboard'),
    design: l('报表设计稿', 'Report designs'),
    dataset: l('共享数据集', 'Shared datasets'),
  };
  const states: Record<string, string> = {
    published: l('已发布', 'Published'),
    draft: l('草稿', 'Draft'),
    DRAFT: l('草稿', 'Draft'),
    PUBLISH: l('已发布', 'Published'),
    ROLLBACK: l('已回滚', 'Rolled back'),
    WITHDRAW: l('已撤回', 'Withdrawn'),
  };
  const rows =
    data?.rows.map((row) =>
      row.kind === 'dashboard' && row.title.startsWith('$i18n:')
        ? { ...row, title: translate(row.title.slice(6)) }
        : row,
    ) ?? [];
  const visible = selectAssets(rows, section, kind, query);
  const types = (Object.keys(names) as Asset['kind'][]).filter(
    (k) =>
      k !== 'dataset' &&
      (k === 'dashboard' ? boards : k === 'report' ? reports : manage && section === 'all'),
  );
  const placeholder = resources
    ? l('搜索数据集', 'Search datasets')
    : l('搜索名称或目录', 'Search by title or folder');
  return (
    <section className="space-y-4" aria-busy={!data}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm focus-within:ring-2 focus-within:ring-blue-500">
          <Search className="text-slate-400" size={17} />
          <input
            type="search"
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            className="min-w-0 flex-1 bg-transparent outline-none"
            onChange={(e) => {
              search(e.target.value);
              more(24);
            }}
          />
        </label>
        {!resources && section !== 'views' && section !== 'recent' && types.length > 1 && (
          <select
            aria-label={l('资产类型', 'Asset type')}
            className={button}
            value={kind}
            onChange={(e) => {
              filter(e.target.value);
              more(24);
            }}
          >
            <option value="">{l('全部类型', 'All types')}</option>
            {types.map((k) => (
              <option key={k} value={k}>
                {names[k]}
              </option>
            ))}
          </select>
        )}
        <button
          className={button}
          aria-label={l('刷新资产', 'Refresh assets')}
          data-testid="center-refresh"
          onClick={() => {
            warn(false);
            reload((n) => n + 1);
          }}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {failed && (
        <p role="alert">{l('操作未完成，请刷新后重试。', 'Action failed. Refresh and retry.')}</p>
      )}
      {!!data?.failed.length && (
        <p role="alert" className="text-sm text-amber-800">
          {data.failed.map((k) => names[k]).join(' · ')}{' '}
          {l('暂不可用，请刷新或检查权限。', 'unavailable. Refresh or check access.')}
        </p>
      )}
      <p role="status" className="text-sm text-slate-500">
        {!data
          ? l('正在读取…', 'Loading…')
          : visible.length
            ? l('共 ' + visible.length + ' 项', visible.length + ' items')
            : l('没有匹配的资产', 'No matching assets')}
      </p>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visible.slice(0, limit).map((row) => {
          const Icon = icons[row.kind];
          return (
            <li
              key={row.kind + '-' + assetKey(row)}
              data-testid={'asset-' + row.kind + '-' + assetKey(row)}
              className="flex min-w-0 items-start gap-1 rounded-xl border border-slate-200 bg-white p-4 hover:border-blue-300"
            >
              <Link className="min-w-0 flex-1 space-y-2" to={row.href}>
                <div className="flex items-center gap-2 text-xs text-slate-600">
                  <span className={'rounded-md p-2 ' + accents[row.kind]}>
                    <Icon size={17} />
                  </span>
                  {names[row.kind]}
                  {row.exploration && (
                    <span className="rounded bg-blue-50 px-2 py-1 text-blue-800">
                      {l('只读分析', 'Published analysis')}
                    </span>
                  )}
                  {row.analysis && (
                    <span className="rounded bg-teal-50 px-2 py-1 text-teal-800">
                      {l('问数', 'Chat BI')}
                    </span>
                  )}
                </div>
                <h2 className="line-clamp-2 font-semibold break-words">{row.title}</h2>
                <div className="truncate text-xs text-slate-500">
                  {[
                    row.folder,
                    row.version ? 'v' + row.version : '',
                    row.status && states[row.status],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </Link>
              {row.favorite !== undefined && (
                <button
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-50"
                  disabled={saving}
                  aria-pressed={row.favorite}
                  aria-label={
                    (row.favorite ? l('取消收藏', 'Unfavorite') : l('收藏', 'Favorite')) +
                    ' ' +
                    row.title
                  }
                  onClick={() => void star(row)}
                >
                  <Star size={18} className={row.favorite ? 'fill-amber-400 text-amber-500' : ''} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {visible.length > limit && (
        <button className={button} onClick={() => more((n) => n + 24)}>
          {l('显示更多', 'Show more')}
        </button>
      )}
    </section>
  );
}
