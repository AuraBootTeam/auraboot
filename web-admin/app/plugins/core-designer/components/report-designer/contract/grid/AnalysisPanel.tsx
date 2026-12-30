import { ShareBar } from '../ShareBar';
import { ScopedExport } from './ScopedExport';
import { SceneContext } from '../SharedScene';
import { useConditions } from '../Continuity';
import { DrillPath, Documents } from '../DrillPath';
import { PanelContext } from '../panel/Panel';
import { useContext, useCallback, useState, useEffect, useRef, type ReactNode } from 'react';
import type { CellGridReport, GridAnalysis, Parameter } from '../report';
import type { Edit } from './commands';
import { Coordinates } from './coordinates';
import { buttonClass as button, inputClass as input, useLabel } from './GridSetup';
import { request } from '../../services/reportDesignerService';
import {
  cascade,
  initial,
  visible,
  type Query,
  type Output,
  type Path,
  type Target,
} from './analysis';

type Reader = { pid: string; title: string; parameters: Parameter[] };
export function AnalysisSetup({
  doc,
  run,
  idx,
}: {
  doc: CellGridReport;
  run: (edit: Edit) => void;
  idx: Coordinates;
}) {
  const t = useLabel(),
    grid = doc.layout,
    spec = grid.analysis,
    ds = doc.datasets.find((d) => d.id === grid.dataset)!;
  const [open, setOpen] = useState(false);
  const [reports, list] = useState<Reader[]>([]);
  const [params, setParams] = useState<Parameter[]>([]);
  const [err, error] = useState(false);
  const target = spec?.jump?.pid;
  const [pending, choose] = useState('');
  const pid = pending || target;
  useEffect(() => {
    if (!open) return;
    let live = true;
    error(false);
    setParams([]);
    Promise.all([
      request<Reader[]>('/api/report-library'),
      pid
        ? request<Reader[]>('/api/report-library?pid=' + encodeURIComponent(pid))
        : Promise.resolve([]),
    ])
      .then(([all, one]) => {
        if (live) {
          list(all);
          setParams((one[0]?.parameters ?? []).filter((p) => p.kind !== 'dateRange'));
        }
      })
      .catch(() => {
        if (live) error(true);
      });
    return () => {
      live = false;
    };
  }, [open, pid]);
  if (!ds || ds.source.kind === 'semantic') return null;
  const fields = ds.fields;
  const field = (id: string) => fields.find((f) => f.id === id)?.label;
  function edit(fn: (a: GridAnalysis) => void) {
    run((d) => {
      if (d.layout.analysis) fn(d.layout.analysis);
    });
  }
  function levels(next: string[]) {
    edit((a) => {
      a.levels = next;
      delete a.trigger;
      delete a.jump;
    });
    choose('');
  }
  return (
    <details
      data-testid="analysis-setup"
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="border-b bg-white px-3 py-2 text-sm"
    >
      <summary className="cursor-pointer font-medium">
        {t('交互分析', 'Interactive analysis')} · {t('钻取设置', 'Drill settings')}{' '}
        {spec && ' · ' + spec.levels.map(field).join(' › ')}
      </summary>
      {open && (
        <div className="mt-3 space-y-3 rounded-lg border bg-slate-50 p-3">
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={!!spec}
              onChange={(e) => {
                const on = e.target.checked;
                choose('');
                run((d) => {
                  if (!on) delete d.layout.analysis;
                  else d.layout.analysis = { levels: [fields[0].id], details: [] };
                });
              }}
            />
            {t('启用实时钻取', 'Enable live drill-down')}
          </label>
          {spec && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {spec.levels.map((id, i) => (
                  <div key={i} className="flex items-center gap-1">
                    {i > 0 && '›'}
                    <select
                      className={input}
                      aria-label={t('钻取层级', 'Drill level') + (i + 1)}
                      value={id}
                      onChange={(e) =>
                        levels(spec.levels.map((v, k) => (i === k ? e.target.value : v)))
                      }
                    >
                      {fields.map((f) => (
                        <option
                          key={f.id}
                          value={f.id}
                          disabled={id !== f.id && spec.levels.includes(f.id)}
                        >
                          {f.label}
                        </option>
                      ))}
                    </select>
                    {spec.levels.length > 1 && (
                      <button
                        className={button}
                        aria-label={t('移除层级', 'Remove level') + (i + 1)}
                        onClick={() => levels(spec.levels.filter((_, k) => i !== k))}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                <button
                  className={button}
                  disabled={spec.levels.length >= Math.min(fields.length, 6)}
                  onClick={() =>
                    levels([...spec.levels, fields.find((f) => !spec.levels.includes(f.id))!.id])
                  }
                >
                  {t('添加层级', 'Add level')}
                </button>
                <label>
                  {t('汇总值', 'Summary')}{' '}
                  <select
                    className={input}
                    value={spec.amount ?? ''}
                    onChange={(e) =>
                      edit((a) => {
                        if (e.target.value) a.amount = e.target.value;
                        else delete a.amount;
                      })
                    }
                  >
                    <option value="">{t('记录数', 'Record count')}</option>
                    {fields
                      .filter((f) => ['decimal', 'integer'].includes(f.type))
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label} · {t('求和', 'Sum')}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {t('钻取入口', 'Drill cell')}{' '}
                  <select
                    className={input}
                    value={spec.trigger ?? ''}
                    onChange={(e) =>
                      edit((a) => {
                        if (e.target.value) a.trigger = e.target.value;
                        else delete a.trigger;
                      })
                    }
                  >
                    <option value="">{t('仅分析面板', 'Panel only')}</option>
                    {grid.cells
                      .filter(
                        (c) => c.content.kind === 'dimension' && c.content.field === spec.levels[0],
                      )
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {idx.label(c.id)}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap gap-3">
                <b>{t('允许穿透的明细列', 'Detail columns')}</b>
                {fields.map((f) => (
                  <label key={f.id}>
                    <input
                      type="checkbox"
                      value={f.id}
                      disabled={spec.details.length >= 20 && !spec.details.includes(f.id)}
                      checked={spec.details.includes(f.id)}
                      onChange={() =>
                        edit((a) => {
                          a.details = a.details.includes(f.id)
                            ? a.details.filter((k) => k !== f.id)
                            : [...a.details, f.id];
                        })
                      }
                    />{' '}
                    {f.label}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label>
                  {t('跳转报表', 'Linked report')}{' '}
                  <select
                    className={input}
                    value={pid ?? ''}
                    onChange={(e) => {
                      choose(e.target.value);
                      edit((a) => {
                        delete a.jump;
                      });
                    }}
                  >
                    <option value="">{t('不跳转', 'None')}</option>
                    {reports.map((r) => (
                      <option key={r.pid} value={r.pid}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                </label>
                {pid &&
                  params.map((p) => (
                    <label key={p.id}>
                      {p.label} ←{' '}
                      <select
                        className={input}
                        aria-label={t('映射到', 'Map to') + p.label}
                        value={spec.jump?.mapping.find((m) => m.parameter === p.id)?.field ?? ''}
                        onChange={(e) =>
                          edit((a) => {
                            const mapping = (a.jump?.mapping ?? []).filter(
                              (m) => m.parameter !== p.id,
                            );
                            if (e.target.value)
                              mapping.push({ field: e.target.value, parameter: p.id });
                            if (mapping.length) a.jump = { pid, mapping };
                            else delete a.jump;
                          })
                        }
                      >
                        <option value="">{t('不传值', 'Skip')}</option>
                        {spec.levels.map((id) => (
                          <option value={id} key={id}>
                            {field(id)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                {pid && !spec.jump && (
                  <span className="text-amber-800">
                    {t(
                      '至少映射一个已发布报表的单值参数后生效',
                      'Map a published scalar parameter to enable linking',
                    )}
                  </span>
                )}
                {err && <span role="alert">{t('无法读取报表目录', 'Library unavailable')}</span>}
              </div>
              <p className="text-xs text-slate-600">
                {t(
                  '按层级级联筛选。只勾选允许读者查看的明细列。保存后运行并封存，在预览中选择分析或点击指定维度格。',
                  'Cascade filters by level. Select only reader-visible columns. Save and seal, then choose analysis or a linked dimension cell.',
                )}
              </p>
            </>
          )}
        </div>
      )}
    </details>
  );
}

export type Inspect = { id: string; click: (raw: string | null) => void };
import { useSealedAccess } from '../ReaderAccess';
type Job = { runId: string; state: string; pages?: number };
const api = '/api/report-runs';
function PaperViewport({ children, widthMm }: { children: ReactNode; widthMm?: number }) {
  const t = useLabel();
  const viewport = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  const [fit, setFit] = useState(true);
  useEffect(() => {
    const node = viewport.current;
    if (!node || !widthMm) return;
    const measure = () => resize(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [widthMm]);
  const ratio = widthMm && width > 2 ? Math.min(1, ((width - 2) * 25.4) / (widthMm * 96)) : 1;
  const [scale, setScale] = useState(1);
  const zoom = widthMm ? (fit ? ratio : scale) : 0.7;
  return (
    <>
      {widthMm && (
        <div className="paper-zoom flex items-center justify-end gap-2 text-xs text-slate-600">
          <button
            type="button"
            className={button}
            disabled={zoom <= 0.25}
            aria-label={t('缩小', 'Zoom out')}
            onClick={() => {
              setFit(false);
              setScale(Math.max(0.25, zoom - 0.1));
            }}
          >
            −
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className={button}
            disabled={zoom >= 2}
            aria-label={t('放大', 'Zoom in')}
            onClick={() => {
              setFit(false);
              setScale(Math.min(2, zoom + 0.1));
            }}
          >
            +
          </button>
          <button
            type="button"
            className={button}
            onClick={() => {
              setScale(1);
              setFit(!fit);
            }}
          >
            {fit ? t('原始大小', 'Actual size') : t('适应宽度', 'Fit width')}
          </button>
        </div>
      )}
      <div ref={viewport} className="min-w-0 overflow-auto" data-testid="paper-viewport">
        <div className="mx-auto w-max" style={{ zoom }}>
          {children}
        </div>
      </div>
    </>
  );
}

export function LiveAnalysis<Plan>({
  foldOriginal = false,
  exportable = false,
  widthMm,
  id,
  plan,
  render,
}: {
  id: string;
  plan: Plan;
  widthMm?: number;
  foldOriginal?: boolean;
  exportable?: boolean;
  render: (plan: Plan, inspect?: Inspect[]) => ReactNode;
}) {
  const t = useLabel();
  const [response, show] = useState<Output>({ tabs: [] });
  const scene = useContext(SceneContext),
    live = scene?.live;
  const snapshot = useRef(scene);
  const pending = useRef(snapshot.current?.pending.grid);
  const livePanel = useRef<HTMLElement>(null);
  const [paperOpen, showPaper] = useState(false);
  const [query, set] = useState(initial(-1));
  const [busy, working] = useState(false),
    [error, warn] = useState(false);
  const [expanded, expand] = useState(new Set<string>());
  const [linked, link] = useState<{ job: Job; plan: Plan; title: string; page: number }>();
  const serial = useRef(0);
  useSealedAccess(linked?.job.runId);
  const { tabs, data, target, metric } = response;
  useEffect(() => {
    if (!live || !data || error || busy) return;
    live.grid = query;
    return () => {
      delete live.grid;
    };
  }, [live, data, query, error, busy]);
  const { path } = query;
  useEffect(() => {
    if (foldOriginal && data && !busy && livePanel.current?.closest('[data-business-reader]')) {
      livePanel.current.scrollIntoView?.({ block: 'start' });
    }
  }, [data, busy, foldOriginal]);
  useConditions(
    data && !busy && !error
      ? [
          ...path.map((value, i) => ({ id: '', label: data.labels[i], value })),
          ...(query.minimum || query.maximum
            ? [
                {
                  id: '',
                  label: t('金额区间', 'Amount range'),
                  value: { start: query.minimum, end: query.maximum },
                  amount: true,
                },
              ]
            : []),
        ]
      : [],
    'grid',
  );
  const display = (key: string | null) =>
    key === null ? t('空值', 'Null') : key || t('空文本', 'Empty text');
  const load = useCallback(
    async (q: Query) => {
      const n = ++serial.current;
      working(true);
      warn(false);
      link(undefined);
      try {
        const res = await request<Output>(api + '/' + id + '/analysis', {
          method: 'POST',
          body: JSON.stringify(q),
        });
        if (n !== serial.current) return;
        if (
          pending.current === q &&
          (!res.data ||
            !res.tabs.some((tab) => tab.index === q.sheet) ||
            !q.path.every((v, i) => res.data?.options[i]?.includes(v)))
        )
          throw Error('UNAVAILABLE');
        set(q);
        show(res);
        expand(new Set());
      } catch {
        if (n === serial.current) {
          if (pending.current === q) snapshot.current?.reject();
          warn(true);
          show({ tabs: [] });
          set(initial(-1));
        }
      } finally {
        if (n === serial.current) {
          pending.current = undefined;
          working(false);
        }
      }
    },
    [id],
  );
  useEffect(() => {
    const invalidate = () => {
      serial.current++;
    };
    // A StrictMode probe unmounts before this microtask. Only start the live read.
    const current = serial.current;
    queueMicrotask(() => {
      if (current === serial.current) {
        if (snapshot.current) delete snapshot.current.pending.grid;
        void load(pending.current ?? initial(-1));
      }
    });
    return () => {
      invalidate();
    };
  }, [load]);
  async function jump(to: Target, job?: Job, page = 1) {
    const n = ++serial.current;
    working(true);
    warn(false);
    try {
      let task =
        job ??
        (await request<Job>(api, {
          method: 'POST',
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({
            pid: to.pid,
            revision: to.revision,
            publication: to.publication,
            parameters: to.parameters,
            options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
          }),
        }));
      for (let i = 0; i < 30 && ['QUEUED', 'RUNNING', 'WAIT_RETRY'].includes(task.state); i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (n !== serial.current) return;
        task = await request<Job>(api + '/' + task.runId);
      }
      if (task.state !== 'SUCCEEDED') throw new Error('TARGET');
      const next = await request<Plan>(api + '/' + task.runId + '/pages/' + page);
      if (n === serial.current) link({ job: task, plan: next, title: to.title, page });
    } catch {
      if (n === serial.current) {
        link(undefined);
        warn(true);
        show({ tabs: [] });
        set(initial(-1));
      }
    } finally {
      if (n === serial.current) working(false);
    }
  }
  const inspect = tabs.flatMap((tab) =>
    tab.trigger
      ? [
          {
            id: tab.trigger,
            click: (raw: string | null) => load({ ...initial(tab.index), path: [raw] }),
          },
        ]
      : [],
  );
  const drill = (next: Path, details = false) => load({ ...query, path: next, details, page: 0 });
  const compare = data && Number(data.total) > 0 && data.groups.every((g) => Number(g.total) >= 0);
  const tree = data ? visible(data.groups, path.length, expanded) : [];
  return (
    <fieldset
      data-folded={(foldOriginal && !!data && !paperOpen) || undefined}
      disabled={busy}
      className="min-w-0 space-y-3"
    >
      {error && (
        <div role="alert" className="rounded bg-amber-50 p-3 text-amber-900">
          {t(
            '分析不可用，请核对权限、数据范围或发布版本。',
            'Check permissions, range or published revision.',
          )}{' '}
          <button className={button} onClick={() => load(initial(-1))}>
            {t('重新连接', 'Reconnect')}
          </button>
        </div>
      )}
      {busy && <p role="status">{t('正在读取授权数据…', 'Loading permitted data…')}</p>}
      {tabs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-testid="analysis-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.index}
              className={button}
              aria-pressed={query.sheet === tab.index}
              onClick={() => load(initial(tab.index))}
            >
              {t('实时分析', 'Live analysis')} · {tab.label} · {t('钻取', 'Drill')}
            </button>
          ))}
          <span className="text-xs text-slate-600">
            {t('查询当前数据，不改变封存结果。', 'Live data. The sealed result stays unchanged.')}
          </span>
        </div>
      )}
      {linked && target ? (
        <div data-testid="linked-report" className="space-y-2">
          <div className="flex items-center gap-3">
            <button className={button} onClick={() => link(undefined)}>
              ← {t('返回分析', 'Back to analysis')}
            </button>
            <strong>{linked.title}</strong>
            <button
              className={button}
              disabled={linked.page <= 1}
              onClick={() => jump(target, linked.job, linked.page - 1)}
            >
              ‹
            </button>
            {linked.page} / {linked.job.pages}
            <button
              className={button}
              disabled={linked.page >= (linked.job.pages ?? 1)}
              onClick={() => jump(target, linked.job, linked.page + 1)}
            >
              ›
            </button>
          </div>
          <div className="overflow-auto">
            <PanelContext.Provider value={null}>{render(linked.plan)}</PanelContext.Provider>
          </div>
        </div>
      ) : (
        <>
          {data && (
            <section
              ref={livePanel}
              data-testid="live-analysis"
              className="space-y-3 rounded-lg border bg-white p-4 text-slate-800"
            >
              <div className="flex flex-wrap items-center gap-2">
                <button className={button} onClick={() => load(initial(query.sheet))}>
                  {t('重置分析', 'Reset analysis')}
                </button>
                <DrillPath
                  disabled={busy}
                  steps={path.map(display)}
                  amounts={
                    data.ancestors?.length === path.length
                      ? [...data.ancestors, data.total].map(String)
                      : undefined
                  }
                  root={t('全部分组', 'All groups')}
                  current={
                    data.labels[path.length]
                      ? t('下钻至', 'Drill into') + ' ' + data.labels[path.length]
                      : t('末级明细', 'Details')
                  }
                  onGo={(i) => drill(path.slice(0, i))}
                />
                <button className={button + ' ml-auto'} onClick={() => load(initial(-1))}>
                  {t('关闭分析', 'Close analysis')}
                </button>
              </div>
              <div className="drill-filter flex flex-wrap items-center gap-3 rounded bg-slate-50 p-3">
                {data.labels.map((label, i) => (
                  <label key={i}>
                    {label}{' '}
                    <select
                      className={input}
                      aria-label={t('级联参数', 'Cascade ') + (i + 1)}
                      disabled={i > path.length}
                      value={i < path.length ? JSON.stringify(path[i]) : ''}
                      onChange={(e) =>
                        load(
                          cascade(
                            query,
                            i,
                            e.target.value ? JSON.parse(e.target.value) : undefined,
                          ),
                        )
                      }
                    >
                      <option value="">{t('全部', 'All')}</option>
                      {data.options[i].map((value, k) => (
                        <option key={k} value={JSON.stringify(value)}>
                          {display(value)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                {metric && (
                  <div
                    key={JSON.stringify([query.sheet, query.minimum, query.maximum])}
                    className="flex items-center gap-1"
                  >
                    <span>{metric}</span>
                    <input
                      className={input + ' w-24'}
                      aria-label={t('最小值', 'Minimum')}
                      placeholder={t('下限', 'Min')}
                      defaultValue={query.minimum}
                      inputMode="decimal"
                    />
                    <span>–</span>
                    <input
                      className={input + ' w-24'}
                      aria-label={t('最大值', 'Maximum')}
                      placeholder={t('上限', 'Max')}
                      defaultValue={query.maximum}
                      inputMode="decimal"
                    />
                    <button
                      className={button}
                      onClick={(e) => {
                        const [min, max] = e.currentTarget.parentElement!.querySelectorAll('input');
                        void load({
                          ...initial(query.sheet),
                          minimum: min.value.trim(),
                          maximum: max.value.trim(),
                        });
                      }}
                    >
                      {t('应用范围', 'Apply range')}
                    </button>
                  </div>
                )}
              </div>
              <div className="biz-range" data-testid="analysis-scope">
                <span className={query.minimum || query.maximum ? '' : 'sr-only'}>
                  {t('实时范围', 'Live selection')} ·{' '}
                  {path.map(display).join(' / ') || t('全部分组', 'All groups')}{' '}
                  {(query.minimum || query.maximum) &&
                    (query.minimum || '—') + ' ~ ' + (query.maximum || '—')}
                </span>
                {!!data.ancestors?.length && (
                  <strong className="sr-only">{[...data.ancestors, data.total].join(' → ')}</strong>
                )}
                <small>
                  {t(
                    '当前范围仅影响实时分析和明细，封存原表不变。',
                    'Only details below change. Report charts and sealed files keep their own scope.',
                  )}
                </small>
                {exportable && data.columns.length > 0 && (
                  <ScopedExport key={JSON.stringify(query)} id={id} query={query} data={data} />
                )}
              </div>
              <div className="drill-summary flex flex-wrap items-center gap-4">
                <strong data-testid="analysis-total" className="text-lg text-teal-800">
                  {metric ?? t('记录数', 'Count')} · {data.total}
                </strong>
                <span>
                  {data.count} {t('条记录', 'rows')}
                </span>
                {data.columns.length > 0 && (
                  <button className={button} onClick={() => drill(path, !query.details)}>
                    {query.details ? t('收起明细', 'Hide details') : t('查看明细', 'Show details')}
                  </button>
                )}
                {data.columns.length > 0 && (
                  <Documents
                    key={JSON.stringify(query)}
                    scope={{
                      run: id,
                      sheet: query.sheet,
                      path,
                      minimum: query.minimum,
                      maximum: query.maximum,
                    }}
                    title={
                      tabs.find((tab) => tab.index === query.sheet)?.label ?? t('明细', 'Details')
                    }
                  />
                )}
                {target && (
                  <button className="report-action" onClick={() => jump(target)}>
                    {t('打开报表', 'Open report')} · {target.title} ↗
                  </button>
                )}
              </div>
              {!data.count && <p>{t('当前条件下没有记录', 'No matching records')}</p>}
              {tree.length > 0 && (
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-left text-sm" data-testid="analysis-tree">
                    <thead className="sticky top-0 bg-slate-100">
                      <tr>
                        <th className="p-2">{data.labels[path.length]}</th>
                        <th>{t('记录数', 'Count')}</th>
                        <th>{metric}</th>
                        {compare && <th>{t('占当前范围', 'Share of selection')}</th>}
                        <th>{t('操作', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tree.map((g) => {
                        const key = JSON.stringify(g.path),
                          label = display(g.path[g.path.length - 1]),
                          open = expanded.has(key);
                        return (
                          <tr key={key} className="border-b hover:bg-blue-50">
                            <td
                              className="py-2"
                              style={{ paddingLeft: (g.path.length - path.length - 1) * 22 + 6 }}
                            >
                              {g.path.length < data.labels.length && (
                                <button
                                  className="mr-2 w-6 rounded border"
                                  aria-expanded={open}
                                  aria-label={
                                    (open ? t('折叠', 'Collapse ') : t('展开', 'Expand ')) + label
                                  }
                                  onClick={() => {
                                    const next = new Set(expanded);
                                    if (open) next.delete(key);
                                    else next.add(key);
                                    expand(next);
                                  }}
                                >
                                  {open ? '−' : '+'}
                                </button>
                              )}
                              <button
                                className="drill-value font-medium text-blue-700 hover:underline"
                                title={t('钻取该分组', 'Drill into this group')}
                                onClick={() =>
                                  drill(
                                    g.path,
                                    query.details ||
                                      (g.path.length === data.labels.length &&
                                        data.columns.length > 0),
                                  )
                                }
                              >
                                {label}
                              </button>
                            </td>
                            <td>{g.count}</td>
                            <td className="tabular-nums">{metric && g.total}</td>
                            {compare && (
                              <td>
                                <ShareBar value={g.total} total={data.total} />
                              </td>
                            )}
                            <td>
                              {g.path.length < data.labels.length && (
                                <button className="drill-next" onClick={() => drill(g.path)}>
                                  {t('查看', 'View ')}
                                  {data.labels[g.path.length]} →
                                </button>
                              )}
                              {data.columns.length > 0 && (
                                <button className={button} onClick={() => drill(g.path, true)}>
                                  {t('穿透明细', 'Drill through')}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th>{t('合计', 'Total')}</th>
                        <td>{data.count}</td>
                        <td>{metric && data.total}</td>
                        {compare && <td>100%</td>}
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              {query.details && (
                <div data-testid="analysis-details" className="overflow-auto">
                  <table className="w-full text-left">
                    <thead className="bg-teal-50">
                      <tr>
                        {data.columns.map((c, i) => (
                          <th className="p-2" key={i}>
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((r, i) => (
                        <tr key={i} className="border-b">
                          {r.map((v, j) => (
                            <td key={j} className="p-2">
                              {display(v)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-2 flex items-center gap-3">
                    <button
                      className={button}
                      disabled={!query.page}
                      onClick={() => load({ ...query, page: query.page - 1 })}
                    >
                      {t('上一页明细', 'Previous details')}
                    </button>
                    {query.page + 1} / {Math.max(1, Math.ceil(data.count / 25))}
                    <button
                      className={button}
                      disabled={(query.page + 1) * 25 >= data.count}
                      onClick={() => load({ ...query, page: query.page + 1 })}
                    >
                      {t('下一页明细', 'Next details')}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
          {data && foldOriginal && (
            <button
              type="button"
              className="sealed-switch"
              aria-expanded={paperOpen}
              onClick={() => showPaper(!paperOpen)}
            >
              {paperOpen
                ? t('收起封存原表', 'Hide sealed report')
                : t('查看封存原表', 'View sealed report')}{' '}
              · {t('不随钻取变化', 'Unaffected by drill')}
            </button>
          )}
          <PaperViewport widthMm={widthMm}>{render(plan, inspect)}</PaperViewport>
        </>
      )}
    </fieldset>
  );
}
