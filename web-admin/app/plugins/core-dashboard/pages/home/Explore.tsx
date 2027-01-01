import { numeric } from '~/plugins/core-designer/components/report-designer/contract/modeling';
import { DrillPath } from '~/plugins/core-designer/components/report-designer/contract/DrillPath';
import { uid } from '~/plugins/core-designer/components/report-designer/contract/grid/commands';
import './analysis-studio.css';
import './quickReport.css';
import '~/plugins/core-designer/components/report-designer/contract/businessReader.css';
import { MAX_TOP } from './analysisOrder';
import { DraftShelf, Reconcile, PersonalDraft, type Item, type Mode } from './ReportDrafts';
import { RecordActions } from './AnalysisActions';
import { useEffect, useRef, useState } from 'react';
import { savedPlans as list, planKey as key } from './savedPlans';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '~/contexts/AuthContext';
import { userPreferenceService as prefs } from '~/shared/services/userPreferenceService';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
  ModelSetup,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import {
  SharedPicker,
  UpgradeBinding,
} from '~/plugins/core-designer/components/report-designer/contract/SharedPicker';
import { shared } from '~/plugins/core-designer/components/report-designer/contract/catalog';
import {
  reportDesignerService,
  request,
} from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { dashboardService } from '../../services/dashboardService';
import { BusinessCatalog } from './BusinessCatalog';
import { AnswerEvidence } from './AnswerEvidence';
import { SharedQuestion } from './SharedQuestion';
import { Segments } from './Segments';
import { ExploreFields } from './ExploreFields';
import { run, Results, recommendation } from './ExploreWidget';
import {
  fieldMeasure,
  starterPairs,
  quickStart,
  start,
  plan,
  dimensions,
  drill,
  block,
  type Plan,
  type Result,
} from './exploration';

export default function Explore({
  catalog = false,
  assistant = false,
  quick = false,
}: { catalog?: boolean; assistant?: boolean; quick?: boolean } = {}) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const memory = useRef<import('./CatalogPager').Navigation | undefined>(
    catalog && typeof state?.sourceSearch === 'string'
      ? { query: state.sourceSearch, filter: 'all', trail: [''] }
      : undefined,
  );
  const l = useLabel();
  const { hasPermission } = useAuth();
  const manage = hasPermission('report.definition.manage');
  const drafts = hasPermission('report.analysis.draft') && hasPermission('report.analysis.explore');
  const [editing, edit] = useState<Item>();
  const directory = useRef<HTMLDivElement>(null);
  const [fast, mode] = useState(false);
  const [saved, store] = useState<Plan[]>(),
    [p, open] = useState<Plan>(),
    [model, choose] = useState(false),
    [error, warn] = useState(false),
    [busy, lock] = useState(false);
  useEffect(() => {
    let active = true;
    list()
      .then((v) => {
        if (!active) return;
        store(v);
        if (state?.planTitle && !catalog && !quick) {
          const chosen = v.find((item) => item.title === state.planTitle);
          if (chosen) open(chosen);
          else warn(true);
        }
      })
      .catch(() => {
        if (active) warn(true);
      });
    return () => {
      active = false;
    };
  }, [catalog, quick, state]);
  async function persist(title: string, next?: Plan) {
    lock(true);
    warn(false);
    try {
      const others = (await list()).filter((v) => v.title !== title);
      const values = next ? [next, ...others] : others;
      await prefs.set(key, values);
      store(values);
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset
      disabled={busy}
      className="analysis-studio min-w-0 space-y-4 rounded-xl border bg-white p-4"
    >
      {state?.fromSearch && (
        <button className={btn} onClick={() => navigate(-1)}>
          {l('返回搜索结果', 'Back to search results')}
        </button>
      )}
      {error && (
        <p role="alert">
          {l('方案不可用，请检查文件、版本或权限。', 'Check the plan file, version or access.')}
        </p>
      )}
      {p ? (
        <Workspace
          quick={quick || fast}
          simple={quick && !model}
          initial={p}
          editing={editing}
          drafting={drafts}
          close={() => {
            open(undefined);
            edit(undefined);
            mode(false);
            choose(false);
          }}
          save={async (v) => persist(v.title, v)}
          exists={(title) => !!saved?.some((s) => s.title === title)}
        />
      ) : (
        <>
          <h2 className="font-semibold">
            {quick
              ? l('1 · 选择业务数据或打开个人方案', '1 · Select business data or a saved plan')
              : l('选择分析数据源', 'Choose a source')}
          </h2>
          {quick && drafts && (
            <DraftShelf
              reviewing={false}
              open={(v, item) => {
                edit(item);
                open(v);
              }}
            />
          )}
          {quick && manage && <DraftShelf reviewing open={() => {}} />}
          <div className="flex flex-wrap items-center gap-3">
            {!catalog && (
              <button
                className={btn}
                onClick={() => directory.current?.querySelector('input')?.focus()}
              >
                {l('浏览业务目录', 'Browse business data')}
              </button>
            )}
            {!assistant && (
              <button className={btn} onClick={() => choose(!model)}>
                {l('选择业务模型', 'Choose business model')}
              </button>
            )}
            {manage && (
              <SharedPicker
                append
                actionLabel={
                  assistant ? l('开始问数', 'Ask about data') : l('开始分析', 'Start analysis')
                }
                choose={(entry, r) => open(start(entry.title, shared(entry, r)))}
              />
            )}
            <label className={btn + ' cursor-pointer'}>
              {l('导入方案', 'Import plan')}
              <input
                type="file"
                className="sr-only"
                accept=".json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  lock(true);
                  warn(false);
                  try {
                    if (file.size > 512000) throw Error();
                    open(plan(JSON.parse(await file.text())));
                  } catch {
                    warn(true);
                  } finally {
                    lock(false);
                  }
                }}
              />
            </label>
          </div>
          {model && (
            <ModelSetup
              create={(doc) => open(start(doc.title, doc.datasets[0]))}
              cancel={() => choose(false)}
            />
          )}
          <div ref={directory}>
            <BusinessCatalog
              remember={memory}
              quick={quick}
              manage={manage}
              open={(next, fast) => {
                choose(false);
                mode(fast);
                open(next);
              }}
            />
          </div>
          <h3 className="border-t pt-4 font-medium">{l('我的方案', 'My plans')}</h3>
          {saved?.length === 0 && (
            <p className="text-sm text-slate-500">
              {l('保存方案后，可在此重新运行。', 'Saved plans can be reopened here.')}
            </p>
          )}
          {saved?.map((s) => (
            <div className="flex justify-between rounded bg-slate-50 p-2" key={s.title}>
              <button className="text-blue-700" onClick={() => open(s)}>
                {s.title}
              </button>
              <button
                className={btn}
                onClick={() => {
                  if (window.confirm(l('删除方案？', 'Delete plan?')))
                    void persist(s.title).catch(() => warn(true));
                }}
              >
                {l('删除', 'Delete')}
              </button>
            </div>
          ))}
        </>
      )}
    </fieldset>
  );
}
type Props = {
  drafting: boolean;
  editing?: Item;
  quick: boolean;
  simple: boolean;
  initial: Plan;
  close: () => void;
  save: (v: Plan) => Promise<void>;
  exists: (title: string) => boolean;
};
function Workspace({ simple, quick, drafting, editing, initial, close, save, exists }: Props) {
  const l = useLabel(),
    { hasPermission } = useAuth();
  const manage = hasPermission('report.definition.manage');
  const [draftOptions, chooseDraft] = useState(!!editing);
  const [compact, simplify] = useState(simple);
  const [mode, review] = useState<Mode>();
  const [inspected, inspect] = useState('');

  const [entry] = useState(() =>
    simple && quick && !editing ? quickStart(initial, uid()) : initial,
  );
  const [p, update] = useState(entry),
    [draft, saveDraft] = useState<string>(),
    [result, show] = useState<Result>(),
    [parents, back] = useState<{ plan: Plan; name: string }[]>([]),
    [busy, lock] = useState(false),
    [note, message] = useState(''),
    [error, warn] = useState(''),
    [link, to] = useState('');
  const [previewError] = useState(() =>
    l(
      '未能生成预览，请检查字段与权限后重新运行。',
      'Check fields and permissions, then run again.',
    ),
  );
  const [auto] = useState(
    () => simple && quick && !editing && dimensions(entry).length > 0 && entry.measures.length > 0,
  );
  useEffect(() => {
    if (!auto) return;
    const controller = new AbortController();
    const { signal } = controller;
    lock(true);
    void Promise.resolve()
      .then(() => {
        if (!signal.aborted) return run(plan(entry), signal, !manage);
      })
      .then((value) => {
        if (!signal.aborted) show(value);
      })
      .catch(() => {
        if (!signal.aborted) warn(previewError);
      })
      .finally(() => {
        if (!signal.aborted) lock(false);
      });
    return () => controller.abort();
  }, [auto, entry, manage, previewError]);
  const parent = parents.at(-1)?.plan;
  const easy = quick && compact;
  const simpleFields =
    easy &&
    !parent &&
    p.rows.length === 1 &&
    !p.columns.length &&
    p.measures.length === 1 &&
    p.measures[0].kind === 'aggregate' &&
    p.measures[0].op === 'sum' &&
    !p.buckets?.length &&
    !p.levels?.length;
  const nextLevel = p.levels?.[0];
  const drillLabel = nextLevel
    ? l('下钻至', 'Drill into') +
      ' ' +
      (p.ds.fields.find((f) => f.id === nextLevel)?.label ?? nextLevel)
    : parent && !parent.levels?.length
      ? l('明细', 'Details')
      : l('点击数值查明细', 'Select a value for details');
  const selectedMetric = parent?.measures.find((m) => m.id === inspected) ?? parent?.measures[0];
  const [past, remember] = useState<Plan[]>([]),
    [future, redo] = useState<Plan[]>([]);
  function restore(previous: boolean) {
    const source = previous ? past : future;
    const target = source.at(-1);
    if (!target) return;
    if (previous) {
      remember(past.slice(0, -1));
      redo([...future, p]);
    } else {
      redo(future.slice(0, -1));
      remember([...past, p]);
    }
    update(target);
    back([]);
    show(undefined);
    if (easy && dimensions(target).length && target.measures.length)
      void action(async () => show(await run(plan(target), undefined, !manage)));
    review(undefined);
    saveDraft(undefined);
    to('');
    message('');
    warn('');
  }
  function set(next: Plan) {
    if (
      !next.top ||
      dimensions(next).some((a) => next.ds.fields.find((f) => f.id === a)?.type !== 'string')
    )
      next = { ...next, remainder: undefined };
    if (next.levels?.some((f) => dimensions(next).includes(f)))
      next = { ...next, levels: next.levels.filter((f) => !dimensions(next).includes(f)) };
    if (next !== p && JSON.stringify({ ...next, title: p.title }) !== JSON.stringify(p)) {
      remember([...past.slice(-29), p]);
      redo([]);
    }
    if (
      (p.top || p.sort !== 'source') &&
      (next.top !== p.top || next.sort !== p.sort || next.rank !== p.rank)
    )
      show(undefined);
    update(next);
    review(undefined);
    saveDraft(undefined);
    to('');
  }
  function change(patch: Partial<Plan>) {
    set({ ...p, ...patch });
    show(undefined);
    message('');
    warn('');
    to('');
  }
  async function action(fn: () => Promise<void>) {
    lock(true);
    message('');
    warn('');
    to('');
    try {
      await fn();
    } catch {
      warn(
        l(
          '操作失败，请检查字段、指标依赖、数据量和访问权限。',
          'Check fields, metric dependencies, volume and access.',
        ),
      );
    } finally {
      lock(false);
    }
  }
  function execute(v: Plan) {
    show(undefined);
    set(v);
    return action(async () => show(await run(plan(v), undefined, !manage)));
  }
  async function generate(kind: 'board' | 'reader') {
    review(undefined);
    const v = plan(p),
      title = v.title;
    if (kind === 'board') {
      const type = 'smart-exploration';
      const board = await dashboardService.create({
        title,
        scope: 'personal',
        widgets: [
          {
            id: 'exploration',
            type,
            componentType: type,
            x: 0,
            y: 0,
            w: 12,
            h: 8,
            props: {},
            config: { title, visualization: { exploration: v } },
          },
        ],
      });
      if (!board.code) throw Error('MISSING_CODE');
      to('/dashboards/view/' + encodeURIComponent(board.code));
    } else {
      const dsl = {
          ...block(v, !!v.remainder),
          readerView: {
            view: v.view,
            sort: v.remainder ? 'source' : v.sort,
            top: v.remainder ? 0 : v.top,
            rank: Math.max(
              0,
              v.measures.findIndex((m) => m.id === v.rank),
            ),
          },
        },
        code = 'explore_' + crypto.randomUUID().replaceAll('-', '');
      await request('/api/report-definitions/paper', {
        method: 'POST',
        body: JSON.stringify({
          trial: { code, dsl, parameters: {} },
          options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: null },
        }),
      });
      const record = await reportDesignerService.save(dsl, { code });
      const path = '/report-designer/' + encodeURIComponent(record.pid);
      if (quick) saveDraft(path);
      to(path);
    }
  }
  const source = p.ds.source,
    recommend = recommendation(p);
  const savePlan = (
    <button
      className={easy ? 'report-action' : btn}
      onClick={() =>
        action(async () => {
          const v = plan(p);
          if (exists(v.title) && !window.confirm(l('覆盖同名方案？', 'Replace saved plan?')))
            return;
          await save(v);
          message(l('方案已保存', 'Plan saved'));
        })
      }
    >
      {l('保存方案', 'Save plan')}
    </button>
  );
  return (
    <fieldset
      data-quick-mode={easy || undefined}
      className="analysis-work @container min-w-0 space-y-4"
      disabled={busy}
    >
      <div className="analysis-head flex flex-wrap items-center gap-3">
        <button className={btn} onClick={close}>
          {l('返回方案', 'Back to plans')}
        </button>
        <input
          className={input}
          maxLength={80}
          aria-label={l('方案名称', 'Plan name')}
          value={p.title}
          onChange={(e) => set({ ...p, title: e.target.value })}
        />
        <span className="text-sm text-slate-500">
          {source.kind === 'shared'
            ? l('共享数据集', 'Shared dataset') + ' v' + source.version
            : l('业务模型', 'Business model')}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            className={btn}
            disabled={!past.length}
            onClick={() => restore(true)}
          >
            {l('撤销分析操作', 'Undo analysis change')}
          </button>
          <button
            type="button"
            className={btn}
            disabled={!future.length}
            onClick={() => restore(false)}
          >
            {l('重做分析操作', 'Redo analysis change')}
          </button>
        </div>
      </div>
      {source.kind === 'shared' && (
        <div className="question-host">
          {manage && (
            <UpgradeBinding
              key={source.code + source.version}
              dataset={p.ds}
              apply={(ds) => change({ ds })}
            />
          )}
          <SharedQuestion
            result={result}
            key={source.code + '.' + source.version}
            p={p}
            clear={() => {
              show(undefined);
              saveDraft(undefined);
              warn('');
              to('');
            }}
            apply={(next, answer) => {
              back([]);
              set(next);
              show(answer);
            }}
          />
        </div>
      )}
      {quick && !easy && (
        <div className="analysis-guide rounded-lg bg-blue-50 p-3">
          <strong>{l('2 · 拖拽字段', '2 · Arrange fields')}</strong>
          <p>
            {l(
              '把部门等分类拖到行，金额拖到指标。需要交叉表时再添加列。设置筛选后运行分析，核对分组和总计。',
              'Drag categories to rows and amounts to measures. Add columns for a pivot. Filter, run and check totals.',
            )}
          </p>
        </div>
      )}
      {((result && !easy) || parent) && (
        <DrillPath
          steps={parents.map((s) => s.name)}
          root={l('返回汇总', 'Back to summary')}
          current={drillLabel}
          onGo={(i) => {
            back(parents.slice(0, i));
            void execute(parents[i].plan);
          }}
        />
      )}
      {!easy && (
        <div className="flex flex-wrap items-center gap-2">
          <button className={btn} aria-pressed={compact} onClick={() => simplify(!compact)}>
            {compact ? l('专业设置', 'Advanced settings') : l('轻量分析', 'Compact analysis')}
          </button>
          {compact && !easy && (
            <>
              <span>
                {l('保留已有筛选与分组', 'Existing filters and groups retained')} ·{' '}
                {p.ds.filters.length}
              </span>
              <select
                className={input}
                aria-label={l('追加行维度', 'Add row field')}
                value=""
                onChange={(e) => change({ rows: [...p.rows, e.target.value] })}
              >
                <option disabled value="">
                  {l('追加行维度', 'Add row field')}
                </option>
                {p.ds.fields
                  .filter((f) => !dimensions(p).includes(f.id))
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
              </select>
              <select
                className={input}
                aria-label={l('追加指标', 'Add measure')}
                value=""
                onChange={(e) => {
                  const f = p.ds.fields.find((f) => f.id === e.target.value);
                  if (f) change({ measures: [...p.measures, fieldMeasure(p.ds, f, uid())] });
                }}
              >
                <option disabled value="">
                  {l('追加指标', 'Add measure')}
                </option>
                {p.ds.fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <span>
                {dimensions(p)
                  .map((id) => p.ds.fields.find((f) => f.id === id)?.label)
                  .join(' / ')}{' '}
                → {p.measures.map((m) => m.label).join(' / ')}
              </span>
            </>
          )}
        </div>
      )}
      {result && !easy && (
        <div className="flex flex-wrap gap-2 text-sm" data-testid="pivot-shortcuts">
          {p.ds.fields
            .filter((f) => !numeric(f) && !dimensions(p).includes(f.id))
            .slice(0, 4)
            .map((f) => (
              <button
                className={btn}
                key={f.id}
                disabled={dimensions(p).length + p.measures.length >= 10}
                onClick={() => execute({ ...p, columns: [...p.columns, f.id], view: 'table' })}
              >
                {l('按列展开', 'Pivot by')} · {f.label}
              </button>
            ))}
          {p.columns.length > 0 && (
            <button
              className={btn}
              onClick={() => execute({ ...p, rows: p.columns, columns: p.rows, view: 'table' })}
            >
              {l('转置结果', 'Transpose')}
            </button>
          )}
        </div>
      )}
      <div className={compact ? 'min-w-0' : 'analysis-layout'}>
        {!compact && (
          <>
            <ExploreFields key={parent ? 'detail' : 'summary'} p={p} change={change} />
            <Segments p={p} change={change} />
          </>
        )}
        {easy && (
          <aside className="simple-fields">
            <strong>{l('报表设置', 'Report settings')}</strong>
            <p>
              {l('业务数据', 'Business data')} · {p.title}
            </p>
            {simpleFields && p.measures[0].kind === 'aggregate' ? (
              <>
                <label>
                  {l('查看指标', 'Measure')}
                  <select
                    aria-label={l('查看指标', 'Measure')}
                    value={p.measures[0].field}
                    onChange={(e) => {
                      const field = p.ds.fields.find((f) => f.id === e.target.value);
                      if (field)
                        execute({ ...p, measures: [fieldMeasure(p.ds, field, p.measures[0].id)] });
                    }}
                  >
                    {p.ds.fields
                      .filter(
                        (f) =>
                          (numeric(f) && !p.rows.includes(f.id)) ||
                          p.measures.some((m) => m.kind === 'aggregate' && m.field === f.id),
                      )
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {l('如何分组', 'Group by')}
                  <select
                    aria-label={l('如何分组', 'Group by')}
                    value={p.rows[0]}
                    onChange={(e) => execute({ ...p, rows: [e.target.value] })}
                  >
                    {p.ds.fields
                      .filter((f) => !numeric(f) || p.rows.includes(f.id))
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            ) : (
              <p>
                {dimensions(p).length
                  ? l(
                      '切换专业设置可修改多维分组和指标。',
                      'Use advanced settings to edit this plan.',
                    )
                  : l(
                      '先选择右侧的报表建议，或打开专业设置。',
                      'Choose a suggested report or open advanced settings.',
                    )}
              </p>
            )}
            {p.ds.filters.length > 0 && (
              <p>
                {l('已应用筛选', 'Applied filters')} · {p.ds.filters.length}
              </p>
            )}
            {p.top > 0 && <p>Top {p.top}</p>}
            <button className={btn} onClick={() => simplify(false)}>
              {l('专业设置', 'Advanced settings')}
            </button>
            {result && savePlan}
            {result && drafting && (
              <button
                type="button"
                className={btn}
                aria-expanded={draftOptions}
                onClick={() => chooseDraft(!draftOptions)}
              >
                {draftOptions
                  ? l('收起保存选项', 'Hide save options')
                  : l('保存为个人草稿', 'Save as private draft')}
              </button>
            )}
          </aside>
        )}
        <section className="analysis-output">
          <div className="analysis-run flex flex-wrap items-center gap-2 border-t pt-4">
            {easy && simpleFields && (
              <strong className="quick-title">
                {l('按', 'By ')}
                {p.ds.fields.find((f) => f.id === p.rows[0])?.label} · {p.measures[0].label}
                {l('合计', ' total')}
              </strong>
            )}
            <button
              disabled={!dimensions(p).length || !p.measures.length || !p.title.trim()}
              className="report-action"
              onClick={() => execute(p)}
            >
              {easy && result ? l('刷新', 'Refresh') : l('运行分析', 'Run analysis')}
            </button>
            {!easy && (
              <>
                <select
                  className={input}
                  value={p.rank ?? p.measures[0]?.id ?? ''}
                  aria-label={l('排序指标', 'Rank by')}
                  onChange={(e) => set({ ...p, rank: e.target.value })}
                >
                  {p.measures.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <select
                  className={input}
                  aria-label={l('排序', 'Sort')}
                  value={p.sort}
                  onChange={(e) => set({ ...p, sort: e.target.value as Plan['sort'] })}
                >
                  <option value="source">
                    {p.top ? l('默认降序', 'Default descending') : l('原序', 'Source')}
                  </option>
                  <option value="desc">{l('降序', 'Descending')}</option>
                  <option value="asc">{l('升序', 'Ascending')}</option>
                </select>
                <label className="text-sm">
                  Top N{' '}
                  <input
                    className={input + ' w-20'}
                    type="number"
                    min={0}
                    max={MAX_TOP}
                    value={p.top || ''}
                    placeholder={l('全部', 'All')}
                    onChange={(e) =>
                      set({
                        ...p,
                        top: Math.min(MAX_TOP, Math.max(0, Math.floor(Number(e.target.value)))),
                      })
                    }
                  />
                </label>
              </>
            )}
            {(['table', 'bar', 'line'] as const).map((k) => (
              <button
                key={k}
                className={btn + (p.view === k ? ' font-bold text-blue-700' : '')}
                aria-pressed={p.view === k}
                onClick={() => set({ ...p, view: k })}
              >
                {k === 'table'
                  ? easy
                    ? l('表格', 'Table')
                    : l('透视表', 'Pivot')
                  : k === 'bar'
                    ? l('柱状图', 'Bars')
                    : l('折线图', 'Line')}
                {!easy && recommend === k && l(' · 推荐', ' · Suggested')}
              </button>
            ))}
          </div>
          {!result && !busy && !error && (
            <div className="analysis-hint" role="status">
              <strong>
                {!dimensions(p).length
                  ? l('选择分组字段', 'Choose a grouping field')
                  : !p.measures.length
                    ? l('添加统计指标', 'Add a measure')
                    : !p.title.trim()
                      ? l('填写方案名称', 'Name your plan')
                      : l('可运行分析', 'Ready to run')}
              </strong>
              <p>
                {dimensions(p).length && p.measures.length
                  ? [
                      dimensions(p)
                        .map((id) => p.ds.fields.find((f) => f.id === id)?.label)
                        .join(' / '),
                      p.measures.map((m) => m.label).join(' / '),
                    ].join(' · ')
                  : l(
                      '拖入字段，或点击字段旁的行、列和 ∑。',
                      'Drag a field or use the row, column and ∑ buttons.',
                    )}
              </p>
              {!parent &&
                starterPairs(p).map(({ axis, metric }) => (
                  <button
                    key={JSON.stringify([axis.id, metric.id])}
                    className={btn}
                    data-testid="analysis-suggestion"
                    data-axis={axis.id}
                    data-metric={metric.id}
                    onClick={() =>
                      execute({
                        ...p,
                        rows: [axis.id],
                        measures: [fieldMeasure(p.ds, metric, uid())],
                      })
                    }
                  >
                    {l('按', 'Group by ')}
                    {axis.label} · {l('求和', 'Sum ')}
                    {metric.label}
                  </button>
                ))}
            </div>
          )}
          {busy && <p role="status">{l('正在处理…', 'Working…')}</p>}
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}

          {quick && drafting && (
            <PersonalDraft
              compact={easy && !draftOptions}
              initial={editing}
              ready={!!result}
              p={p}
            />
          )}
          {result && (
            <>
              {easy && p.measures[0] && (
                <div className="quick-answer" data-testid="quick-answer">
                  <span>
                    {p.measures[0].label} · {l('筛选后合计', 'Filtered total')}
                  </span>
                  <strong>
                    {result.totals[p.measures[0].id]?.toLocaleString(undefined, {
                      style: p.measures[0].format.kind === 'percent' ? 'percent' : 'decimal',
                      maximumFractionDigits: p.measures[0].format.scale,
                    }) ?? '—'}
                  </strong>
                  <small>
                    {result.groups.length} {l('个分组', 'groups')} ·{' '}
                    {l('点击数值查看明细', 'Select a value for details')}
                  </small>
                </div>
              )}
              {quick && !easy && (
                <div className="flex flex-wrap gap-3">
                  <strong>{l('3 · 核对分组与合计', '3 · Verify groups and totals')}</strong>
                  <span>
                    {l('筛选后分组', 'Filtered groups')} {result.groups.length}
                  </span>
                </div>
              )}

              <Results
                summary={!!simpleFields}
                shares={!!simpleFields}
                exclude={
                  dimensions(p).length === 1 && !p.buckets?.length && !p.remainder
                    ? (g) => {
                        const value = g.key[0];
                        if (value == null) return;
                        void execute({
                          ...p,
                          ds: {
                            ...p.ds,
                            filters: [
                              ...p.ds.filters,
                              {
                                field: dimensions(p)[0],
                                operator: 'ne',
                                missing: 'reject',
                                value: { kind: 'literal', value },
                              },
                            ],
                          },
                        });
                      }
                    : undefined
                }
                onKeep={(g) => {
                  try {
                    const { ds, buckets } = drill(p, g);
                    void execute({ ...p, ds, buckets });
                  } catch {
                    warn(l('请选择非空原始分组', 'Choose a nonempty source group'));
                  }
                }}
                key={JSON.stringify([p.rank, p.sort, p.view, p.top])}
                data={result}
                p={p}
                onDrill={
                  parent && !p.levels?.length && !parent.levels?.length
                    ? undefined
                    : (g, measure) => {
                        if (p.remainder && g.key.every((k) => k === p.remainder)) {
                          warn(
                            l(
                              '取消合并其他并重新运行后可下钻。',
                              'Turn off Other and run again to drill.',
                            ),
                          );
                          return;
                        }
                        inspect(measure ?? p.measures[0].id);
                        back([
                          ...parents,
                          {
                            plan: p,
                            name: g.key.map((k) => k || l('空文本', 'Empty text')).join(' / '),
                          },
                        ]);
                        void execute(drill(p, g));
                      }
                }
              />

              {manage && mode && (
                <Reconcile
                  key={mode}
                  mode={mode}
                  p={p}
                  result={result}
                  cancel={() => review(undefined)}
                  saved={(pid) => {
                    const path = '/report-designer/' + encodeURIComponent(pid);
                    review(undefined);
                    if (quick) saveDraft(path);
                    to(path);
                  }}
                />
              )}
              <AnswerEvidence
                key={JSON.stringify([p, result])}
                detail={!!parent}
                p={p}
                result={result}
              />
              {parent && p.buckets?.some((rule) => !rule.label) ? (
                <p role="status">
                  {l(
                    '当前集合仅展示分组结果。请改用字段筛选后核对原单。',
                    'This set shows groups only. Use field filters to verify original documents.',
                  )}
                </p>
              ) : (
                parent && (
                  <div className="space-y-2">
                    {p.ds.source.kind === 'shared' && (
                      <select
                        value={selectedMetric?.id}
                        aria-label={l('核查指标', 'Review measure')}
                        className={input}
                        onChange={(e) => inspect(e.target.value)}
                      >
                        {parent.measures.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {selectedMetric?.kind === 'derived' && (
                      <p>
                        {l('衍生指标仅追溯来源行数', 'Derived metrics show source row counts only')}
                      </p>
                    )}
                    <RecordActions
                      key={JSON.stringify([manage, p.ds, selectedMetric?.id])}
                      dataset={p.ds}
                      manage={manage}
                      metric={
                        selectedMetric?.kind === 'aggregate'
                          ? { field: selectedMetric.field, op: selectedMetric.op }
                          : undefined
                      }
                    />
                  </div>
                )
              )}
              <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                {!easy && savePlan}
                {manage && !quick && (
                  <>
                    <button
                      className={btn}
                      onClick={() =>
                        action(async () => {
                          const a = document.createElement('a');
                          a.href = URL.createObjectURL(
                            new Blob([JSON.stringify(plan(p))], { type: 'application/json' }),
                          );
                          a.download = 'analysis.json';
                          a.click();
                          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
                        })
                      }
                    >
                      {l('导出方案', 'Export plan')}
                    </button>
                  </>
                )}
                {!quick && hasPermission('dashboard.update') && hasPermission('dashboard.read') && (
                  <button className={btn} onClick={() => action(() => generate('board'))}>
                    {l('生成个人看板', 'Create dashboard')}
                  </button>
                )}
                {manage && (
                  <>
                    {quick ? (
                      <p className="w-full font-semibold">
                        {l(
                          '4 · 生成草稿。区块适合汇总展示，自由表格适合逐格排版。',
                          '4 · Save a draft. Use Block for summaries or CellGrid for cell formatting.',
                        )}
                      </p>
                    ) : (
                      <button
                        className={btn}
                        data-testid="prepare-reader"
                        onClick={() => action(() => generate('reader'))}
                      >
                        {l('发布只读分析…', 'Publish read-only analysis…')}
                      </button>
                    )}
                    <button
                      disabled={quick && (!p.title.trim() || !!draft)}
                      className={btn}
                      onClick={() => {
                        to('');
                        review('block');
                      }}
                    >
                      {l('生成区块报表', 'Create Block')}
                    </button>
                    <button
                      disabled={quick && (!p.title.trim() || !!draft)}
                      className={btn}
                      onClick={() => {
                        to('');
                        review('grid');
                      }}
                    >
                      {l('生成自由表格', 'Create CellGrid')}
                    </button>
                  </>
                )}
                {quick && draft && (
                  <>
                    <button
                      className={btn}
                      onClick={() => {
                        saveDraft(undefined);
                        to('');
                      }}
                    >
                      {l('另建草稿', 'Create another draft')}
                    </button>
                    <Link className="report-action" to={draft + '#publish'}>
                      {l('草稿已保存 · 选择分享对象', 'Draft saved · Choose readers')}
                    </Link>
                  </>
                )}
                {link && (
                  <Link className="text-blue-700 underline" to={link}>
                    {l('打开生成结果', 'Open result')}
                  </Link>
                )}
                {note && <span role="status">{note}</span>}
              </div>
              <p className="text-xs leading-5 text-slate-500">
                {l(
                  '方案仅自己可见。排序和 Top N 按维度组合生效，总计包含全部筛选结果。',
                  'Plans are private. Ranking applies to dimension tuples. Totals include all filtered rows.',
                )}
                {manage
                  ? l(
                      ' 排名报表按组合逐行显示。导出方案包含筛选值。发布时请选择分享对象。',
                      ' Ranked reports show one row per tuple. Files contain filters. Share through read-only publication with selected readers.',
                    )
                  : l(
                      ' 如需分享，请联系报表设计者发布只读分析。',
                      ' Ask a designer to publish a read-only analysis to share results.',
                    )}
              </p>
            </>
          )}
        </section>
      </div>
    </fieldset>
  );
}
