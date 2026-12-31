import './analysis-hub.css';
import './assetBrowser.css';
import { BusinessPulse } from './BusinessPulse';
import { AnalysisHighlights, partitionAssets } from './AnalysisHighlights';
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
  Layers,
  Clock3,
  SlidersHorizontal,
  ListChecks,
  Compass,
  PanelsTopLeft,
  Settings2,
  Plus,
  X,
} from 'lucide-react';
import { ReportDateInput } from '~/plugins/core-designer/components/report-designer/contract/ReportDateInput';
import { CatalogPager } from './CatalogPager';
import {
  businessDay,
  resolvePeriod,
  type BusinessPeriod,
} from '~/plugins/core-designer/components/report-designer/contract/businessPeriod';
import { SourceStatus } from '~/plugins/core-designer/components/report-designer/contract/ReaderTools';
import { MyResponsibilities, AssetStewards, FollowUpRecord } from './AnalysisActions';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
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

const Discovery = lazy(() => import('./Discovery').then((m) => ({ default: m.Discovery })));
const Explore = lazy(() => import('./Explore'));
const home = '/home?workspace=analysis';
const button =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm hover:bg-slate-50 disabled:opacity-50';
const icons = { report: BookOpen, dashboard: ChartColumn, design: FilePenLine, dataset: Database };
export default function AnalysisCenter() {
  const { user, impersonation, hasPermission } = useAuth();
  const { locale, t } = useI18n();
  const label = (zh: string, en: string) => (locale.startsWith('zh') ? zh : en);
  const { hash, search } = useLocation();
  const follow = new URLSearchParams(search).get('follow');
  const task = new URLSearchParams(search).get('task');
  const active = !!user && !impersonation;
  const reports = active && hasPermission('report.definition.view');
  const quickTasks = reports
    ? [
        ...(hasPermission('report.fill.submit') ? [['mine', label('我的填报', 'My entries')]] : []),
        ...(hasPermission('report.fill.review')
          ? [['review', label('待我复核', 'My reviews')]]
          : []),
        ...(hasPermission('report.export.execute')
          ? [
              ['exports', label('导出文件', 'Exports')],
              ...(hasPermission('report.schedule.manage')
                ? [['failures', label('订阅失败', 'Failed deliveries')]]
                : []),
            ]
          : []),
      ]
    : [];
  const boards = active && hasPermission('dashboard.read');
  const manage = reports && hasPermission('report.definition.manage');
  const explore = manage || (active && hasPermission('report.analysis.explore'));
  const access = { reports, boards, manage };
  const author = manage || (explore && hasPermission('report.analysis.draft'));
  const role = manage
    ? label('管理工作区', 'Administration')
    : author
      ? label('制表工作区', 'Author workspace')
      : explore
        ? label('分析工作区', 'Analyst workspace')
        : label('阅读工作区', 'Reader workspace');
  const tabs: Partial<Record<Section, string>> = {};
  if (reports || boards) {
    tabs.all = label('全部资产', 'Assets');
    tabs.favorite = label('我的收藏', 'Favorites');
    if (reports) tabs.views = label('只读分析', 'Published analyses');
    if (reports) tabs.recent = label('最近报表', 'Recent reports');
    if (manage) tabs.dataset = label('共享数据集', 'Shared datasets');

    if (reports) tabs.tasks = label('任务与订阅', 'Jobs and subscriptions');
    if (manage) tabs.manage = label('管理', 'Administration');
  }
  if (explore && !tabs.all) tabs.all = label('统一搜索', 'Search');
  if (explore) tabs.business = label('业务数据目录', 'Business data');
  if (author) tabs.quick = label('快速制表', 'Quick report');
  if (explore) tabs.explore = label('自助分析', 'Explore');
  const section = (hash.slice(1) || (reports || boards ? 'all' : 'explore')) as Section;
  const primaryAction = author
    ? ['quick', label('从业务数据制表', 'Build from business data')]
    : explore
      ? ['business', label('选择数据开始分析', 'Choose data to analyze')]
      : reports
        ? ['recent', label('接着上次阅读', 'Continue reading')]
        : ['favorite', label('打开常用看板', 'Open saved dashboards')];
  const navIcons = {
    all: Layers,
    favorite: Star,
    recent: Clock3,
    views: BookOpen,
    business: Database,
    explore: Compass,
    quick: FilePenLine,
    dataset: Database,
    tasks: ListChecks,
    manage: Settings2,
  };
  const allowed = Object.hasOwn(tabs, section);
  const scope = JSON.stringify([
    user?.tenantId,
    user?.pid ?? user?.id,
    access,
    explore,
    author,
    section,
  ]);
  return (
    <main data-testid="analysis-center" className="analysis-hub">
      <nav aria-label={label('分析中心导航', 'Analysis navigation')}>
        <Link className="hub-return" to="/home">
          <ArrowLeft size={16} />
          {label('工作台', 'Workbench')}
        </Link>
        {(
          [
            [label('找数', 'Find'), ['all', 'favorite', 'recent', 'views']],
            [label('分析与制作', 'Create'), ['business', 'explore', 'quick', 'dataset']],
            [label('工作', 'Work'), ['tasks', 'manage']],
          ] as [string, Section[]][]
        ).map(([name, keys]) => {
          const entries = keys.filter((k) => tabs[k]);
          return (
            entries.length > 0 && (
              <div key={name}>
                <small>{name}</small>
                {entries.map((k) => {
                  const Icon = navIcons[k];
                  return (
                    <Link
                      key={k}
                      data-testid={'center-' + k}
                      aria-current={section === k ? 'page' : undefined}
                      to={home + '#' + k}
                    >
                      <Icon size={17} />
                      {tabs[k]}
                    </Link>
                  );
                })}
              </div>
            )
          );
        })}
        {(reports || boards) && (
          <div>
            <small>{label('更多入口', 'More')}</small>
            {boards && (
              <Link to="/dashboards">
                <ChartColumn size={17} />
                {label('看板', 'Dashboards')}
              </Link>
            )}
            {reports && (
              <Link to="/report-designer">
                <PanelsTopLeft size={17} />
                {label('报表目录', 'Report library')}
              </Link>
            )}
            {manage && (
              <Link to="/report-designer?workspace=datasets">
                <Database size={17} />
                {label('数据集设计器', 'Dataset designer')}
              </Link>
            )}
          </div>
        )}
      </nav>
      <div className="hub-body">
        <header>
          <h1>{label('分析中心', 'Analysis center')}</h1>
          {allowed && (
            <span className="hub-role" data-testid="workspace-role">
              {role}
            </span>
          )}
          {section === 'all' && allowed && (
            <>
              {quickTasks.map(([id, name]) => (
                <Link key={id} className="hub-task" to={home + '&task=' + id + '#tasks'}>
                  {name}
                  <ArrowUpRight size={14} />
                </Link>
              ))}
              <Link
                data-testid="workspace-action"
                to={home + '#' + primaryAction[0]}
                className="report-action"
              >
                {author ? <Plus size={17} /> : <ArrowUpRight size={17} />}
                {primaryAction[1]}
              </Link>
            </>
          )}
        </header>
        {reports && !manage && new URLSearchParams(search).get('steward') === 'mine' ? (
          <MyResponsibilities key={scope} scope={scope} />
        ) : !allowed ? (
          <p role="alert">
            {label(
              '此栏目不可用，请核对访问权限。',
              'Section unavailable. Check your permissions.',
            )}
          </p>
        ) : section === 'explore' && follow ? (
          <FollowUpRecord key={scope + follow} reference={follow} manage={manage} />
        ) : section === 'business' || section === 'explore' || section === 'quick' ? (
          <Suspense fallback={<p>{label('加载中…', 'Loading…')}</p>}>
            <Explore
              catalog={section === 'business'}
              key={scope + section}
              quick={section === 'quick'}
            />
          </Suspense>
        ) : section === 'tasks' ? (
          <TaskCenter key={scope + task} initiallyOpen initialKind={task} />
        ) : section === 'manage' ? (
          <div key={scope} className="space-y-4">
            <AssetStewards />
            <PortalAdmin />
            <Operations />
          </div>
        ) : (
          <Catalog
            key={scope}
            scope={scope}
            explore={explore}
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

// Only navigation state, never asset metadata or permission decisions.
const positions = new Map<
  string,
  {
    period: BusinessPeriod;
    currentOnly: boolean;
    query: string;
    kind: string;
    limit: number;
    trail: string[];
    folder: string;
    target: string;
  }
>();
function Catalog({
  scope,
  access,
  explore,
  section,
  label: l,
  translate,
}: {
  scope: string;
  access: Access;
  explore: boolean;
  section: Section;
  label: (zh: string, en: string) => string;
  translate: (key: string) => string;
}) {
  const [data, set] = useState<Awaited<ReturnType<typeof loadCatalog>>>();
  const [nonce, reload] = useState(0);
  const { state, key } = useLocation();
  const restore = useRef(positions.get(scope + '|' + (state?.centerKey || key))).current;
  const [folder, topic] = useState(restore?.folder ?? '');
  const [query, search] = useState(restore?.query ?? '');
  const [filtersOpen, setFiltersOpen] = useState(
    !!(restore?.period?.anchor || restore?.currentOnly),
  );
  const [currentOnly, trust] = useState(restore?.currentOnly ?? false);
  const [period, configure] = useState<BusinessPeriod>(
    restore?.period ?? {
      unit: 'month',
      firstMonth: 1,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      anchor: '',
    },
  );
  const selection = resolvePeriod(period);
  function change(next: BusinessPeriod) {
    configure(next);
    resetPages();
  }
  const [kind, setKind] = useState(restore?.kind ?? '');
  function filter(next: string) {
    if (next && next !== 'report') {
      change({ ...period, anchor: '', today: false });
      trust(false);
    }
    if (next !== 'report') topic('');
    setKind(next);
  }
  const [limit, more] = useState(restore?.limit ?? 24);
  const [trail, seek] = useState(restore?.trail ?? ['']);
  const [changed, notice] = useState(false);
  function resetPages() {
    more(24);
    seek(['']);
    notice(false);
  }
  const [saving, save] = useState(false);
  const [failed, warn] = useState(false);
  const [offline, setOffline] = useState(false);
  const write = useRef<AbortController | null>(null);
  const { boards, reports, manage } = access;
  const resources = section === 'dataset';
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    let controller: AbortController | undefined;
    let deadline: number | undefined;
    let initialPending = false;
    const refresh = (quiet = false) => {
      if (quiet && initialPending) return;
      initialPending = false;
      window.clearTimeout(deadline);
      controller?.abort();
      setOffline(!navigator.onLine);
      if (!quiet || document.hidden || !navigator.onLine) set(undefined);
      if (document.hidden || !navigator.onLine) return;
      controller = new AbortController();
      const { signal } = controller;
      initialPending = !quiet;
      if (quiet)
        deadline = window.setTimeout(() => {
          controller?.abort();
          set(undefined);
          warn(true);
        }, 3500);
      void loadCatalog(
        {
          boards:
            boards &&
            trail.length === 1 &&
            !resources &&
            !folder &&
            !period.anchor &&
            !currentOnly &&
            (!kind || kind === 'dashboard') &&
            section !== 'views' &&
            section !== 'recent',
          reports: reports && !resources && (!kind || kind === 'report'),
          manage:
            manage &&
            (resources ||
              (section === 'all' &&
                (kind === 'design' ||
                  (!folder &&
                    !period.anchor &&
                    !currentOnly &&
                    !kind &&
                    !!query.trim() &&
                    trail.length === 1)))),
        },
        signal,
        resources,
        {
          section,
          query,
          folder,
          period: !!period.anchor,
          currentOnly,
          limit: 24,
          cursor: trail.at(-1),
        },
        quiet
          ? undefined
          : (partial) => {
              if (!signal.aborted) {
                initialPending = false;
                set(partial);
              }
            },
      )
        .then((result) => {
          if (!signal.aborted) {
            initialPending = false;
            window.clearTimeout(deadline);
            set(result);
            warn(false);
          }
        })
        .catch((error) => {
          if (!signal.aborted) {
            initialPending = false;
            if (error?.status === 409 && trail.length > 1) {
              window.clearTimeout(deadline);
              set(undefined);
              seek(['']);
              notice(true);
              return;
            }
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
  }, [
    boards,
    reports,
    manage,
    resources,
    section,
    nonce,
    kind,
    query,
    period.anchor,
    folder,
    currentOnly,
    trail,
  ]);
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
  const returned = useRef(false);
  useEffect(() => {
    if (!restore || !data || returned.current) return;
    returned.current = true;
    const target = document.getElementById(restore.target);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [restore, data]);
  const visible = selectAssets(rows, section, kind, query).filter(
    (row) =>
      (!period.anchor || (selection && row.monthQuery)) &&
      (!currentOnly || row.sourceTrust === 'CURRENT'),
  );
  const types = (Object.keys(names) as Asset['kind'][]).filter(
    (k) =>
      k !== 'dataset' &&
      (k === 'dashboard' ? boards : k === 'report' ? reports : manage && section === 'all'),
  );
  const shortcuts = [
    ...(reports ? [{ key: 'report', name: l('查看报表', 'Reports'), icon: BookOpen }] : []),
    ...(boards ? [{ key: 'dashboard', name: l('浏览看板', 'Dashboards'), icon: ChartColumn }] : []),
    ...(manage ? [{ key: 'design', name: l('继续设计', 'Designs'), icon: FilePenLine }] : []),
  ];
  const placeholder = resources
    ? l('搜索数据集', 'Search datasets')
    : section === 'all' && !kind && explore && !folder && !period.anchor && !currentOnly
      ? l(
          '搜索报表、看板、指标、业务数据或个人方案',
          'Search reports, dashboards, measures, business data or plans',
        )
      : reports && (!kind || kind === 'report')
        ? l('搜索名称、指标或目录', 'Search by title, measure or folder')
        : l('搜索名称或目录', 'Search by title or folder');
  const topics = [...new Set(rows.flatMap((r) => (r.folder ? [r.folder] : [])))];
  function remember(target: string) {
    if (positions.size >= 32) positions.delete(positions.keys().next().value!);
    positions.set(scope + '|' + key, {
      period,
      currentOnly,
      query,
      kind,
      limit,
      trail,
      target,
      folder,
    });
  }
  const discover =
    section === 'all' &&
    explore &&
    !offline &&
    !folder &&
    !kind &&
    !period.anchor &&
    !currentOnly &&
    !!query.trim() &&
    trail.length === 1;
  const noMatches =
    data &&
    !visible.length &&
    !data.failed.length &&
    !failed &&
    !offline &&
    !data.reportNext &&
    trail.length === 1;
  const empty = noMatches ? (
    <div className="hub-empty">
      <Search size={22} />
      <strong role="status">{l('没有匹配的资产', 'No matching assets')}</strong>
      {period.anchor ? (
        <>
          <span>
            {l(
              '当前业务期间仅显示支持期间查询的报表。',
              'Only reports that support period queries are shown.',
            )}
          </span>
          <button
            className="report-action"
            onClick={() => {
              change({ ...period, anchor: '', today: false });
              setFiltersOpen(false);
            }}
          >
            {l('忽略期间重搜', 'Search without period')}
          </button>
        </>
      ) : kind || folder || query || currentOnly ? (
        <button className="report-action" onClick={clearFilters}>
          {l('清除条件并查看全部', 'Clear search and filters')}
        </button>
      ) : null}
    </div>
  ) : null;
  function clearFilters() {
    change({ ...period, anchor: '', today: false });
    trust(false);
    search('');
    filter('');
    setFiltersOpen(false);
  }
  const landing =
    !!data &&
    !data.personalFailed &&
    section === 'all' &&
    !folder &&
    !query &&
    !kind &&
    !period.anchor &&
    !currentOnly &&
    trail.length === 1;
  const { picks, rest } = partitionAssets(visible.slice(0, limit), landing);
  function favoriteButton(row: Asset) {
    return (
      row.favorite !== undefined &&
      !(row.kind === 'report' && data?.personalFailed) && (
        <button
          className="rounded-lg p-2 text-slate-400 hover:bg-slate-50"
          disabled={saving}
          aria-pressed={row.favorite}
          aria-label={
            (row.favorite ? l('取消收藏', 'Unfavorite') : l('收藏', 'Favorite')) + ' ' + row.title
          }
          onClick={() => void star(row)}
        >
          <Star size={18} className={row.favorite ? 'fill-amber-400 text-amber-500' : ''} />
        </button>
      )
    );
  }
  return (
    <section className="hub-catalog" aria-busy={!data && !failed && !offline}>
      <div className="hub-tools">
        {section === 'all' && (
          <div className="hub-kinds" data-testid="center-shortcuts">
            {shortcuts.map(({ key: k, name, icon: Icon }) => (
              <button
                key={k}
                aria-pressed={kind === k}
                onClick={() => {
                  filter(kind === k ? '' : k);
                  resetPages();
                }}
              >
                <Icon size={18} />
                {name}
                <span className="ml-auto text-slate-600 tabular-nums">
                  {data &&
                  !data.failed.some((x) => x === k) &&
                  ((!kind && k !== 'design') || kind === k)
                    ? String(visible.filter((r) => r.kind === k).length) +
                      (k === 'report' && data.reportMore ? '+' : '')
                    : '—'}
                </span>
              </button>
            ))}
          </div>
        )}
        {data?.personalFailed && (
          <p role="alert">
            {l(
              '暂时无法读取报表收藏和最近访问，请刷新。',
              'Report favorites and recent visits are unavailable. Refresh to retry.',
            )}
          </p>
        )}
        <div className="hub-search">
          <label>
            <Search className="text-slate-400" size={17} />
            <span className="asset-search-label">{l('找资产', 'Find assets')}</span>
            <input
              id="asset-search"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  search('');
                  resetPages();
                }
                if (
                  e.key === 'Enter' &&
                  query.trim() &&
                  data &&
                  !failed &&
                  rest.length === 1 &&
                  !data.reportMore &&
                  !data.reportNext
                ) {
                  e.preventDefault();
                  document
                    .getElementById('center-link-' + rest[0].kind + '-' + assetKey(rest[0]))
                    ?.click();
                }
              }}
              maxLength={512}
              type="search"
              aria-label={placeholder}
              placeholder={placeholder}
              value={query}
              className="min-w-0 flex-1 bg-transparent outline-none"
              onChange={(e) => {
                search(e.target.value);
                resetPages();
              }}
            />
          </label>
          {reports && !resources && (!kind || kind === 'report') && (
            <>
              <button
                type="button"
                className={button}
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen(!filtersOpen)}
              >
                <SlidersHorizontal size={16} />
                {l('期间与认证', 'Period and certification')}
                {period.anchor && ' · ' + period.anchor}
                {currentOnly && l(' · 已认证且在时效内', ' · Certified and current')}
                {filtersOpen ? ' ▴' : ' ▾'}
              </button>
              <div className="hub-filters" hidden={!filtersOpen}>
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  {l('期间类型', 'Period type')}
                  <select
                    className={button}
                    value={period.unit}
                    onChange={(e) =>
                      change({ ...period, unit: e.target.value as BusinessPeriod['unit'] })
                    }
                  >
                    {Object.entries({
                      month: l('自然月', 'Month'),
                      day: l('单日', 'Day'),
                      quarter: l('自然季度', 'Quarter'),
                      year: l('自然年', 'Year'),
                      fiscalMonth: l('财务月', 'Fiscal month'),
                      fiscalQuarter: l('财务季度', 'Fiscal quarter'),
                      fiscalYear: l('财年', 'Fiscal year'),
                      fiscal445: '4-4-5',
                    }).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                {period.unit.startsWith('fiscal') && (
                  <label>
                    {l('财年起始月', 'Fiscal start month')}
                    <select
                      className={button}
                      value={period.firstMonth}
                      onChange={(e) => change({ ...period, firstMonth: Number(e.target.value) })}
                    >
                      {Array.from({ length: 12 }, (_, i) => (
                        <option key={i} value={i + 1}>
                          {i + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  {period.unit === 'month'
                    ? l('业务月份', 'Business month')
                    : l('业务日期', 'Business date')}
                  <ReportDateInput
                    className={button}
                    type={period.unit === 'month' ? 'month' : 'date'}
                    min={period.unit === 'month' ? '0001-01' : '0001-01-01'}
                    max={period.unit === 'month' ? '9999-12' : '9999-12-31'}
                    value={period.unit === 'month' ? period.anchor.slice(0, 7) : period.anchor}
                    onChange={(e) =>
                      change({
                        ...period,
                        today: false,
                        anchor:
                          e.target.value && e.target.value + (period.unit === 'month' ? '-01' : ''),
                      })
                    }
                  />
                </label>
                <label>
                  {l('业务时区', 'Business time zone')}
                  <select
                    className={button + ' max-w-48'}
                    value={period.zone}
                    onChange={(e) =>
                      change({
                        ...period,
                        zone: e.target.value,
                        anchor: period.today ? businessDay(e.target.value) : period.anchor,
                      })
                    }
                  >
                    {Array.from(
                      new Set([
                        period.zone,
                        'UTC',
                        'Asia/Shanghai',
                        'America/New_York',
                        'Europe/London',
                        ...(Intl.supportedValuesOf?.('timeZone') ?? []),
                      ]),
                    ).map((z) => (
                      <option key={z}>{z}</option>
                    ))}
                  </select>
                </label>
                <button
                  className={button}
                  onClick={() =>
                    change({ ...period, anchor: businessDay(period.zone), today: true })
                  }
                >
                  {l('当地今天', 'Today in zone')}
                </button>
                <label className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={currentOnly}
                    onChange={(e) => {
                      trust(e.target.checked);
                      resetPages();
                    }}
                  />
                  {l('仅已认证且在时效内', 'Certified and current only')}
                </label>
              </div>
            </>
          )}
          {(folder || query || kind || period.anchor || currentOnly) && (
            <button className={button} onClick={clearFilters}>
              <X size={15} />
              {l('重置筛选', 'Clear filters')}
            </button>
          )}
          {section === 'favorite' && types.length > 1 && (
            <select
              aria-label={l('资产类型', 'Asset type')}
              className={button}
              value={kind}
              onChange={(e) => {
                filter(e.target.value);
                resetPages();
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
      </div>
      {picks.length > 0 && (
        <AnalysisHighlights
          rows={picks}
          label={l}
          remember={remember}
          centerKey={key}
          period={period}
          favorite={favoriteButton}
        />
      )}
      {landing && explore && <BusinessPulse scope={scope} manage={manage} />}
      {section === 'all' && reports && (folder || topics.length > 0) && (
        <div className="hub-topics" data-testid="topics">
          <b>{l('业务目录', 'Business folders')}</b>
          {folder ? (
            <button
              className={button}
              onClick={() => {
                topic('');
                resetPages();
              }}
            >
              {folder} ×
            </button>
          ) : (
            topics.map((f) => (
              <button
                key={f}
                className="max-w-full rounded-full bg-blue-50 px-3 py-2 break-all text-blue-800 hover:bg-blue-100"
                onClick={() => {
                  topic(f);
                  resetPages();
                }}
              >
                {f}
              </button>
            ))
          )}
        </div>
      )}
      {failed && (
        <p role="alert">{l('操作未完成，请刷新后重试。', 'Action failed. Refresh and retry.')}</p>
      )}
      {!!data?.failed.length && (
        <p role="alert" className="text-sm text-amber-800">
          {data.failed.map((k) => names[k]).join(' · ')}{' '}
          {l('暂不可用，请刷新或检查权限。', 'unavailable. Refresh or check access.')}
        </p>
      )}
      {!noMatches && (
        <p role="status" className="hub-count">
          {offline
            ? l('连接中断，恢复后将重新加载。', 'Offline. The catalog will reload when connected.')
            : failed && !data
              ? l('未能读取资产', 'Could not load assets')
              : !data
                ? l('正在读取…', 'Loading…')
                : l('本页 ' + visible.length + ' 项', visible.length + ' items on this page')}
        </p>
      )}
      {period.anchor && (
        <p className="text-sm text-slate-600">
          {selection ? (
            <>
              {selection.name} {selection.start} – {selection.end} · {selection.zone} ·{' '}
              {l(
                '按业务日查询，数据覆盖以结果为准。',
                'Business dates. Check results for coverage.',
              )}
            </>
          ) : (
            l('期间无效，请调整日期。', 'Invalid period. Adjust date.')
          )}
        </p>
      )}
      {data && !visible.length && !query && !kind && ['favorite', 'recent'].includes(section) && (
        <Link className="text-sm text-blue-700 underline" to={home + '#all'}>
          {l('去全部资产浏览', 'Browse all assets')}
        </Link>
      )}
      {landing && picks.length > 0 && rest.length > 0 && (
        <h2 className="other-assets">{l('其他资产', 'Other assets')}</h2>
      )}
      <ul className="hub-results">
        {rest.map((row) => {
          const Icon = icons[row.kind];
          const target = 'center-link-' + row.kind + '-' + assetKey(row);
          return (
            <li
              key={row.kind + '-' + assetKey(row)}
              data-testid={'asset-' + row.kind + '-' + assetKey(row)}
            >
              <Link
                className="hub-result"
                to={row.href}
                id={target}
                state={{
                  fromCenter: section,
                  centerKey: key,
                  businessPeriod: period,
                }}
                onClick={() => remember(target)}
              >
                <span className={'hub-icon hub-' + row.kind}>
                  <Icon size={17} />
                </span>
                <div className="hub-type">
                  {names[row.kind]}
                  {row.seen && (
                    <span className="text-xs">
                      {l('最近查看', 'Viewed')} {new Date(row.seen).toLocaleDateString()}
                    </span>
                  )}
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
                {row.kind === 'report' &&
                  query.trim() &&
                  ![row.title, row.folder].some((v) =>
                    v?.toLowerCase().includes(query.trim().toLowerCase()),
                  ) && (
                    <span className="text-xs text-blue-800">
                      {l('命中报表指标', 'Matched report measure')}
                    </span>
                  )}
                {row.kind === 'report' && <SourceStatus value={row} />}
                <div className="hub-meta">
                  {[
                    row.folder,
                    row.version ? 'v' + row.version : '',
                    row.status && states[row.status],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </Link>
              {favoriteButton(row)}
            </li>
          );
        })}
      </ul>
      {discover ? (
        <Suspense fallback={<p>{l('搜索中…', 'Searching…')}</p>}>
          <Discovery
            key={query + ':' + nonce}
            query={query.trim()}
            manage={manage}
            remember={() => remember('asset-search')}
            empty={empty}
          />
        </Suspense>
      ) : (
        empty
      )}
      <CatalogPager
        changed={changed}
        page={trail.length}
        previous={
          trail.length > 1
            ? () => {
                set(undefined);
                seek(trail.slice(0, -1));
                notice(false);
              }
            : undefined
        }
        next={
          data?.reportNext
            ? () => {
                set(undefined);
                seek([...trail, data.reportNext!]);
                notice(false);
              }
            : undefined
        }
      />
      {visible.length > limit && (
        <button className={button} onClick={() => more((n) => n + 24)}>
          {l('显示更多', 'Show more')}
        </button>
      )}
    </section>
  );
}
