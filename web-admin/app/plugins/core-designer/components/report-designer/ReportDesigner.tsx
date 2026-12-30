import { ReaderDock } from './contract/ReaderDock';
import { ReaderRail } from './contract/ReaderRail';
import { SharedScene, SceneActions, type Scene } from './contract/SharedScene';
import { locked, matchesInput } from './contract/panel/bindings';
import { Continuity, ReadingTools, visibleConditions, type Condition } from './contract/Continuity';
import './contract/reader.css';
import { ArrowLeft, ChartColumn, FileSpreadsheet } from 'lucide-react';
import { ReaderReview } from '~/plugins/core-dashboard/pages/home/ReaderReview';
import { PersonalQueries } from './contract/panel/PersonalQueries';
import { resolvePeriod } from './contract/businessPeriod';
import { SourceStatus, type Trust } from './contract/ReaderTools';
import { readerQuery } from './contract/readerQuery';
import { TaskCenter } from './contract/TaskCenter';
import { ReportApp } from './contract/ReportApp';
import { EmbeddedReader } from './contract/EmbeddedReader';
import { Operations } from './contract/Operations';
import { usePanel, PanelContext, PanelFields } from './contract/panel/Panel';
import { submitValues, type Values } from './contract/panel/engine';
import { DatasetStudio } from './contract/DatasetStudio';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth, usePermission } from '~/contexts/AuthContext';
import { request } from './services/reportDesignerService';
import { ContractPanel, type Definition } from './contract/ContractPanel';
import { useLabel, inputClass } from './contract/grid/GridSetup';
import type { CellGridReport } from './contract/report';
import { EntryPanel } from './contract/grid/EntryPanel';
import { RuntimePanel } from './contract/grid/RuntimePanel';
import { Sheet, type Plan } from './contract/grid/PaperPanel';
import { ParameterFields, type Params } from './contract/grid/TrialPanel';

import { type Place, useVisit, usePortal, PortalAdmin } from './contract/Portal';
import { ReaderAccess, publicationProbe } from './contract/ReaderAccess';
import { PublishedPage } from '~/plugins/core-dashboard/screen/ReportTile';
type Reader = Trust & {
  monthQuery?: boolean;
  analysis?: boolean;
  place: Place;
  fill?: boolean;
  pid: string;
  title: string;
  generation: number;
  revision: number;
  panel?: CellGridReport['panel'];
  parameters: CellGridReport['parameters'];
};
type Props = {
  tasks?: boolean;
  datasets?: boolean;
  datasetCode?: string;
  reportId?: string;
  onSaveComplete?: (pid: string) => void;
  read?: boolean;
};
type Draft = { pid: string; title: string; version: number };
const base = '/report-designer';
const wrap = 'flex-1 overflow-auto bg-slate-50 px-6 py-8 text-slate-800';
function ReaderView(props: { report: Reader; route?: Values }) {
  const r = props.report;
  const [observed, setObserved] = useState<Reader>();
  const current = observed?.pid === r.pid && observed.generation === r.generation ? observed : r;
  return (
    <ReaderAccess
      key={r.pid + '.' + r.generation}
      probe={publicationProbe(r, (next) => {
        if (current.sourceTrust !== next.sourceTrust || current.dataAsOf !== next.dataAsOf)
          setObserved(next);
      })}
    >
      {props.route || r.fill || r.analysis ? (
        <ReaderContent {...props} report={current} />
      ) : (
        <SharedScene
          report={current}
          identity={[r.pid, r.revision, r.generation].join('.')}
          fields={r.parameters}
          panel={r.panel}
        >
          {(saved) => <ReaderContent {...props} report={current} saved={saved} />}
        </SharedScene>
      )}
    </ReaderAccess>
  );
}
function ReaderBack() {
  const { state, search } = useLocation();
  const t = useLabel();
  const section = state?.fromCenter;
  if (['all', 'recent', 'views', 'favorite'].includes(section))
    return (
      <Link
        to={'/home?workspace=analysis#' + section}
        state={{ centerKey: state.centerKey }}
        className="inline-flex min-h-10 items-center text-sm text-blue-700 hover:underline"
      >
        {t('返回分析中心', 'Back to analysis center')}
      </Link>
    );
  if (new URLSearchParams(search).get('jobs') === '1')
    return (
      <Link to="/home?workspace=analysis#tasks" className="text-blue-700">
        {t('返回我的任务', 'Back to tasks')}
      </Link>
    );
  return (
    <a href={base} className="text-blue-700">
      {t('返回目录', 'Back to library')}
    </a>
  );
}
const defaults: Values = {};
function ReaderContent({
  report: r,
  route,
  saved,
}: {
  report: Reader;
  route?: Values;
  saved?: Scene;
}) {
  const t = useLabel();
  useVisit(r.pid);
  const ctx = usePanel(
    r.panel,
    r.parameters,
    {
      pid: r.pid,
      revision: r.revision,
      publication: r.generation,
    },
    saved?.params,
  );
  const { state } = useLocation();
  const reading = !route && !r.fill && !r.analysis;
  const SymbolIcon = r.panel?.dashboard ? ChartColumn : FileSpreadsheet;
  const selection =
    !saved && !route && r.monthQuery ? resolvePeriod(state?.businessPeriod) : undefined;
  const targets = r.parameters.filter(
    (p) => p.kind === 'dateRange' && p.input === 'user' && !p.readOnly,
  );
  const [axis, chooseAxis] = useState(targets.length === 1 ? targets[0].id : '');
  const [plain, setParams] = useState<Params>(() =>
    saved
      ? Object.fromEntries(
          Object.entries(saved.params).filter(
            (p): p is [string, Params[string]] => !Array.isArray(p[1]),
          ),
        )
      : selection && axis
        ? { [axis]: { start: selection.start, end: selection.end } }
        : {},
  );
  const requiresAxis = !!selection && !axis;
  const params = r.panel ? ctx.state.values : plain;
  const periodValue = params[axis];
  const originalPeriod =
    !!selection &&
    typeof periodValue === 'object' &&
    periodValue &&
    !Array.isArray(periodValue) &&
    periodValue.start === selection.start &&
    periodValue.end === selection.end;
  const [tools, showTools] = useState(false);
  const [folded, fold] = useState(false);
  const [chartScope, publish] = useState<Condition[]>([]);
  const [gridScope, grid] = useState<Condition[]>([]);
  const writable = r.parameters.filter((p) => p.input === 'user' && !p.readOnly);
  const displayed: Values = {};
  const labels: string[] = [];
  for (const p of writable) {
    if (r.panel && ctx.state.hidden[p.id]) continue;
    const v = params[p.id] ?? p.default ?? '';
    displayed[p.id] = v;
    if (!v) continue;
    const text = Array.isArray(v)
      ? v.join(', ')
      : typeof v === 'object'
        ? v.start + ' – ' + v.end
        : p.kind === 'select'
          ? (p.options.find((o) => o.value === v)?.label ?? v)
          : v;
    labels.push(p.label + ' · ' + text);
  }
  const conditions = [...visibleConditions(writable, displayed), ...chartScope, ...gridScope];
  const canFold = !!(writable.length || selection || r.panel);
  const hide =
    reading &&
    folded &&
    !requiresAxis &&
    readerQuery(r.parameters, params, r.panel ? ctx.invalid : undefined) === 'ready';
  return (
    <Continuity.Provider value={reading ? { conditions, publish, grid } : null}>
      <PanelContext.Provider value={r.panel ? ctx : null}>
        <div className={!route && !r.fill ? 'business-reader-frame' : 'contents'}>
          {!route && !r.fill && <ReaderRail />}
          <main
            data-reading-tools={tools || undefined}
            data-business-reader={(!route && !r.fill) || undefined}
            data-reader={
              r.analysis && !route
                ? 'analysis'
                : reading
                  ? r.panel?.dashboard
                    ? 'dashboard'
                    : 'report'
                  : undefined
            }
            data-from-center={(reading && !!state?.fromCenter) || undefined}
            className={
              route
                ? 'h-full min-w-0 overflow-auto bg-slate-50 p-2 text-slate-800'
                : 'flex-1 overflow-auto bg-slate-50 p-2 text-slate-800 max-md:fixed max-md:inset-0 max-md:z-50 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:break-words md:px-6 md:py-8 max-md:[&_button]:min-h-11 max-md:[&_summary]:min-h-11'
            }
          >
            <div className="mx-auto max-w-screen-xl space-y-5 max-md:space-y-2">
              {reading || (r.analysis && !route) ? (
                <header className="reader-head">
                  <div className="reader-back">
                    <ArrowLeft size={15} aria-hidden />
                    <ReaderBack />
                    <SourceStatus value={r} />
                  </div>
                  <div className="reader-title">
                    <SymbolIcon aria-hidden size={22} />
                    <h1>
                      {r.title} <small>· v{r.revision}</small>
                    </h1>
                  </div>
                  {reading && (
                    <button
                      className="ux-tool reader-more"
                      aria-expanded={tools}
                      onClick={() => showTools(!tools)}
                    >
                      {tools ? t('收起工具', 'Hide tools') : t('更多工具', 'More tools')}
                    </button>
                  )}
                  {reading && <ReaderReview key={axis} />}
                  <SceneActions
                    values={Object.fromEntries(
                      writable
                        .filter(
                          (p) =>
                            !locked(p, params) &&
                            (!p.visibleWhen || matchesInput(p.visibleWhen, params)) &&
                            !ctx.state.hidden[p.id] &&
                            !ctx.state.disabled[p.id] &&
                            Object.hasOwn(displayed, p.id),
                        )
                        .map((p) => [p.id, displayed[p.id]]),
                    )}
                  />
                  <ReadingTools
                    labels={labels}
                    folded={hide}
                    canFold={canFold}
                    fold={() => fold(!hide)}
                  />
                </header>
              ) : (
                <>
                  {!route && <ReaderBack />}
                  <h1 className="text-2xl font-semibold">
                    {r.title} · v{r.revision}
                  </h1>
                  <SourceStatus value={r} />
                </>
              )}
              <div hidden={hide} className={reading ? 'reader-filters' : 'contents'}>
                {selection && (
                  <div className="flex flex-wrap gap-2 text-sm">
                    {targets.length > 1 && (
                      <label>
                        {t('业务日期字段', 'Business date field')}
                        <select
                          value={axis}
                          onChange={(e) => {
                            const id = e.target.value;
                            chooseAxis(id);
                            const next = { ...plain };
                            delete next[axis];
                            if (id) next[id] = { start: selection.start, end: selection.end };
                            setParams(next);
                          }}
                        >
                          <option value="">{t('请选择', 'Select')}</option>
                          {targets.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {originalPeriod || requiresAxis ? (
                      <>
                        {t('目录期间', 'Catalog period')} · {selection.name} · {selection.zone}
                      </>
                    ) : (
                      t(
                        '已修改目录期间，请以当前日期为准。',
                        'Catalog period changed. Check the current dates.',
                      )
                    )}
                  </div>
                )}
                {r.panel ? (
                  <PanelFields ctx={ctx} scope={r.pid + '.' + r.revision} />
                ) : (
                  <ParameterFields
                    available={r.parameters.filter((p) => p.input === 'user')}
                    params={plain}
                    setParams={setParams}
                  />
                )}
                {!route &&
                  !r.panel &&
                  !r.fill &&
                  !r.analysis &&
                  writable.length > 0 &&
                  !requiresAxis && (
                    <PersonalQueries
                      scope={[r.pid, r.revision, r.generation].join('.')}
                      ctx={{
                        ...ctx,
                        invalid: readerQuery(r.parameters, plain) !== 'ready',
                        parameters: writable,
                        state: { ...ctx.state, values: displayed },
                        restore: (values) => {
                          const next: Params = {};
                          for (const p of writable) {
                            const v = values[p.id];
                            if (v !== undefined && !Array.isArray(v)) next[p.id] = v;
                          }
                          setParams(next);
                        },
                      }}
                    />
                  )}
                {!route && !r.panel && Object.keys(plain).length > 0 && (
                  <button
                    className="text-sm text-blue-700 hover:underline"
                    onClick={() => setParams({})}
                  >
                    {t('恢复默认条件', 'Reset filters')}
                  </button>
                )}
              </div>
              {r.fill && r.place.entry && (
                <EntryPanel
                  target={r}
                  key={r.pid + r.generation}
                  taskSearch={!route && typeof window !== 'undefined' ? location.search : undefined}
                />
              )}
              {r.analysis && (
                <PublishedPage
                  standalone={!route}
                  publication={r.generation}
                  pid={r.pid}
                  values={route ?? defaults}
                  fresh={false}
                />
              )}
              <RuntimePanel
                embedded={!!route}
                conditions={labels.join(' / ')}
                key={axis}
                reader={
                  !route && !r.fill && !r.analysis
                    ? requiresAxis
                      ? 'missing'
                      : readerQuery(r.parameters, params, r.panel ? ctx.invalid : undefined)
                    : undefined
                }
                permissions={r.place}
                jobs={
                  !!route ||
                  (typeof window !== 'undefined' &&
                    new URLSearchParams(location.search).get('jobs') === '1')
                }
                input={{
                  pid: r.pid,
                  revision: r.revision,
                  publication: r.generation,
                  parameters: { ...submitValues(params, r.panel), ...route },
                  options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
                }}
                render={(plan: Plan, triggers) => (
                  <Sheet triggers={triggers} plan={plan} page={plan.pages[0]} />
                )}
              />
            </div>
            {(reading || (!route && !r.fill && r.analysis)) && (
              <ReaderDock
                filter={reading && canFold}
                tools={tools}
                expand={showTools}
                unfold={() => fold(false)}
              />
            )}
          </main>
        </div>
      </PanelContext.Provider>
    </Continuity.Provider>
  );
}

export function ReportEmbed({
  pid,
  source,
  notify,
}: {
  pid: string;
  source: string;
  notify: (state: string) => void;
}) {
  const [report, set] = useState<Reader>();
  useEffect(() => {
    let live = true;
    request<Reader[]>('/api/report-library?pid=' + encodeURIComponent(pid))
      .then((rows) => {
        if (!live) return;
        if (rows[0]?.pid === pid) set(rows[0]);
        else notify('unavailable');
      })
      .catch(() => {
        if (live) notify('unavailable');
      });
    return () => {
      live = false;
    };
  }, [pid, notify]);
  return report?.pid === pid ? (
    <EmbeddedReader
      key={pid + '.' + report.generation + '.' + source}
      pid={pid}
      source={source}
      notify={notify}
    >
      {(route) => <ReaderContent report={report} route={route} />}
    </EmbeddedReader>
  ) : null;
}

export function ReportDesigner(props: Props) {
  const { user, impersonation } = useAuth();
  const manage = usePermission('report.definition.manage');
  if (manage && !props.reportId && props.datasets) {
    return (
      <DatasetStudio
        initialCode={props.datasetCode}
        key={JSON.stringify([
          user?.tenantId,
          user?.pid ?? user?.id,
          !!impersonation,
          props.datasetCode,
        ])}
      />
    );
  }
  return (
    <Workspace
      key={JSON.stringify([
        props.reportId,
        props.read,
        manage,
        user?.tenantId,
        user?.pid ?? user?.id,
        !!impersonation,
      ])}
      {...props}
      manage={manage}
    />
  );
}

function Workspace({
  tasks,
  reportId: id,
  read,
  onSaveComplete,
  manage,
}: Props & { manage: boolean }) {
  const t = useLabel();
  const [definition, edit] = useState<Definition>();
  const [library, list] = useState<Reader[]>();
  const portal = usePortal(library);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [err, fail] = useState(false);
  const [limit, more] = useState(30);
  const [query, search] = useState('');
  useEffect(() => {
    let live = true;
    async function load() {
      if (id && manage && !read) {
        const d = await request<Definition>('/api/report-definitions/' + encodeURIComponent(id));
        if (d.pid !== id || d.dsl?.version !== '2.1.0') throw Error('REPORT_VERSION_REQUIRED');
        if (live) edit(d);
      } else {
        const [published, editable] = await Promise.all([
          request<Reader[]>('/api/report-library' + (id ? '?pid=' + encodeURIComponent(id) : '')),
          manage && !id ? request<Draft[]>('/api/report-definitions') : Promise.resolve([]),
        ]);
        if (id && published[0]?.pid !== id) throw Error('NOT_AVAILABLE');
        if (live) {
          list(published);
          setDrafts(editable);
        }
      }
    }
    void load().catch(() => {
      if (live) fail(true);
    });
    return () => {
      live = false;
    };
  }, [id, manage, read]);
  if (definition)
    return (
      <ContractPanel
        initial={definition}
        manage={manage}
        onSave={onSaveComplete}
        onExit={() => edit(undefined)}
      />
    );
  if (err)
    return (
      <main className={wrap}>
        <p role="alert">
          {t('报表不可用，请核对发布状态和权限。', 'Check publication status and access.')}
        </p>
        <ReaderBack />
      </main>
    );
  if (id)
    return library?.[0] ? (
      <ReaderView report={library[0]} />
    ) : (
      <p role="status">{t('正在打开报表…', 'Opening report…')}</p>
    );
  function section(title: string, rows: (Draft | Reader)[]) {
    const filtered = rows.filter((r) =>
      r.title?.toLowerCase().includes(query.trim().toLowerCase()),
    );
    return (
      <section className="rounded-xl border bg-white p-5">
        <h2 className="mb-3 font-semibold">
          {title} · {filtered.length}
        </h2>
        {filtered.slice(0, limit).map((r) => (
          <div
            key={r.pid}
            className="flex items-center gap-1 border-t"
            data-testid={'portal-' + r.pid + ('revision' in r ? '' : '-draft')}
          >
            <a
              className="flex min-w-0 flex-1 items-center justify-between gap-2 py-3 text-sm hover:text-blue-700"
              href={
                ('revision' in r ? '/reports/view/' : base + '/') +
                r.pid +
                ('revision' in r && portal.mode === 'tasks' ? '?jobs=1' : '')
              }
            >
              <span className="break-all">
                {r.title}
                {'revision' in r && r.place.folder && (
                  <small className="block text-slate-500">{r.place.folder}</small>
                )}
              </span>
              <span className="text-slate-500">
                {'revision' in r
                  ? t('阅读', 'Read') + ' v' + r.revision
                  : t('编辑', 'Edit') + ' v' + r.version}{' '}
                →
              </span>
            </a>
            {'revision' in r && portal.actions(r)}
          </div>
        ))}
        {filtered.length > limit && (
          <button className="mt-3 text-blue-700" onClick={() => more(limit + 30)}>
            {t('加载更多', 'Load more')}
          </button>
        )}
        {!filtered.length && (
          <p className="py-5 text-sm text-slate-500">{t('暂无匹配报表', 'No matching reports')}</p>
        )}
      </section>
    );
  }
  return (
    <main className={wrap}>
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center gap-4">
          {manage && (
            <Link
              className="rounded-md border bg-white px-3 py-2 text-sm text-blue-800"
              to="/report-designer?workspace=datasets"
            >
              {t('数据集设计器', 'Dataset designer')}
            </Link>
          )}
          <h1 className="mr-auto text-2xl font-semibold">{t('报表目录', 'Report library')}</h1>
          <input
            type="search"
            className={inputClass}
            aria-label={t('搜索报表', 'Search reports')}
            placeholder={t('搜索报表', 'Search reports')}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              more(30);
            }}
          />
          {manage && (
            <button className="report-action" disabled={!library} onClick={() => edit({})}>
              {t('新建或导入报表模板', 'Create or Import report template')}
            </button>
          )}
        </header>
        {library && portal.navigation}
        {library && <TaskCenter initiallyOpen={tasks} />}
        {manage && library && (
          <>
            <PortalAdmin />
            <ReportApp />
            <Operations />
          </>
        )}
        {library ? (
          <div className={manage && portal.mode === 'all' ? 'grid gap-5 lg:grid-cols-2' : ''}>
            {section(t('已发布', 'Published'), portal.rows)}
            {manage &&
              portal.mode === 'all' &&
              section(t('设计工作区', 'Design workspace'), drafts)}
          </div>
        ) : (
          <p>{t('正在加载目录…', 'Loading library…')}</p>
        )}
      </div>
    </main>
  );
}
