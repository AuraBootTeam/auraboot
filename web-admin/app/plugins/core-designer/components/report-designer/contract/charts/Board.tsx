import Decimal from 'decimal.js';
import { dates, readableMark, memberColors, overview, portions } from './reading';
import { Continuity, Surface, useConditions } from '../Continuity';
import { MetricReview } from './MetricReview';
import { readView, ViewTools, chartConditions, type Links } from './Insights';

import { DrillPath, Documents } from '../DrillPath';
import type { InitialBoard } from '../grid/dashboardPreview';
import { GeoSummary } from './GeoSummary';
import { mapView } from './geoAudit';
import { heatPage } from './heatmap';
import { layer, layerRows } from './layers';
import { SceneContext } from '../SharedScene';

import { createContext, useRef, useContext, useEffect, useState, type ReactNode } from 'react';
import { request } from '../../services/reportDesignerService';
import { useBus } from '../panel/Panel';
import { useLabel, buttonClass } from '../grid/GridSetup';
import { Plot } from './Plot';
import { project, type Chart, type Key, type Selection, type Board } from './model';
import {
  Maximize2,
  Minimize2,
  Undo2,
  Ellipsis,
  RefreshCw,
  MousePointer2,
  ArrowDownToLine,
  RotateCcw,
} from 'lucide-react';

import { StageView, type Rotation } from './Stage';
import { Pivot } from './PivotPanel';
type Link = { selection?: Selection; choose: (s?: Selection) => void };
const Frozen = createContext<Link | null>(null);
const button = buttonClass + ' inline-flex items-center justify-center gap-1.5';
export function SealedPlot({
  id,
  plot,
  labels,
}: {
  id: string;
  plot: import('../charts/Plot').PaperPlot;
  labels: string[];
}) {
  const bus = useBus(),
    link = useContext(Frozen);
  const [local, set] = useState<number[]>([]);
  const selected = link
    ? labels.flatMap((label, i) => (link.selection?.keys.includes(label) ? [i] : []))
    : local;
  function select(indices: number[]) {
    const keys = indices.map((i) => labels[i]);
    set(indices);
    link?.choose(keys.length ? { source: id, group: 'paper', keys, prefix: [] } : undefined);
  }
  return (
    <Plot
      paper={plot}
      shape={plot.shape}
      legend={plot.legend}
      series={plot.series}
      labels={labels}
      selected={selected}
      onBrush={select}
      onPick={(i) => {
        select([i]);
        bus?.send({ event: 'pick', source: id, value: labels[i] });
      }}
    />
  );
}

type State = { board?: Board; stamp?: Date; busy?: boolean; error?: boolean };
function useBoard(id: string, initial?: InitialBoard) {
  const [version, reload] = useState(0);
  const [paused, pause] = useState(false);
  const [state, set] = useState<State>({});
  useEffect(() => {
    const controller = new AbortController();

    async function read() {
      set((s) => ({ ...s, busy: true }));
      try {
        const board =
          initial && version === 0
            ? await initial
            : await request<Board>('/api/report-runs/' + id + '/charts', {
                signal: controller.signal,
              });
        if (controller.signal.aborted) return;
        if (!board) {
          set({ error: true });
          return;
        }
        set({ board, stamp: new Date() });
      } catch {
        if (!controller.signal.aborted) set({ error: true });
      }
    }
    void read();
    return () => controller.abort();
  }, [id, version, initial]);
  useEffect(() => {
    const interval = state.board?.refreshSeconds;
    if (paused || state.busy || !interval) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') reload((n) => n + 1);
    }, interval * 1000);
    return () => clearInterval(timer);
  }, [paused, state.board, state.busy]);
  return { state, paused, pause, refresh: () => reload((n) => n + 1) };
}

function Tile({
  run,
  chart,
  selection,
  choose,
  reset,
  glance,
  guided,
  secondary,
}: {
  secondary?: boolean;
  guided?: boolean;
  run: string;
  chart: Chart;
  reset: number;
  glance?: boolean;
} & Link) {
  const bus = useBus(),
    t = useLabel();
  const { spec, labels } = chart;
  const [drill, mode] = useState(false);
  const [item, inspect] = useState<number>();
  useEffect(() => inspect(undefined), [chart, reset]);
  const [page, move] = useState(0);
  const [columnPage, moveColumn] = useState(0);
  const [seen, remember] = useState(reset);
  if (reset !== seen) {
    remember(reset);
    inspect(undefined);
    move(0);
    moveColumn(0);
    mode(false);
  }
  const owner = selection?.source === spec.id;
  const path = owner
    ? selection.prefix
    : selection
      ? selection.prefix.slice(0, spec.levels.length - 1)
      : [];
  const name = (v: Key) => (v === null ? t('空值', 'Null') : v || t('空文本', 'Empty text'));
  const matrix =
    spec.mark === 'heatmap' && path.length + 1 < spec.levels.length
      ? heatPage(chart, path, selection, page, columnPage, name)
      : undefined;
  const geo =
    spec.mark === 'flow' || spec.mark === 'region' ? mapView(chart, path, selection) : undefined;
  const rows = geo?.rows ?? (matrix ? [] : project(chart, path, selection));
  if (spec.mark === 'track')
    rows.sort((a, b) => (a.axes?.order ?? Infinity) - (b.axes?.order ?? Infinity));
  if (guided && !dates(rows) && ['bar', 'donut', 'pie', 'area', 'line'].includes(spec.mark))
    rows.sort((a, b) =>
      a.value == null
        ? Number(b.value != null)
        : b.value == null
          ? -1
          : new Decimal(b.value).cmp(a.value),
    );
  const shape = guided ? readableMark(spec, rows) : spec.mark;
  if (guided && dates(rows)) rows.sort((a, b) => a.key!.localeCompare(b.key!));
  const palette =
    guided && ['bar', 'donut', 'pie'].includes(shape)
      ? memberColors(chart, path.length)
      : undefined;
  const shares = guided && ['donut', 'pie'].includes(shape) ? portions(rows) : undefined;
  const size = ['region', 'track', 'flow'].includes(spec.mark)
    ? 250
    : spec.mark === 'donut' || spec.mark === 'pie'
      ? 9
      : 16;
  const offset = Math.min(page, Math.max(0, Math.ceil(rows.length / size) - 1)) * size;
  const slice = matrix?.cells ?? rows.slice(offset, offset + size);
  const itemLabel = (i: number) =>
    matrix ? matrix.cells[i].pair.map(name).join(' / ') : name(slice[i].key);
  const { regions, missing, names } = layerRows(spec, path, rows);
  const deeper = path.length + 1 < spec.levels.length;

  const navigate = (keys: Key[]) => {
    inspect(undefined);
    move(0);
    moveColumn(0);
    mode(false);
    choose(
      keys.length ? { source: spec.id, group: spec.group, keys: [], prefix: keys } : undefined,
    );
    bus?.send({ source: spec.id, event: 'drill', value: keys.at(-1) ?? '' });
  };
  function action(indices: number[], brush: boolean) {
    const pairs = matrix ? indices.map((i) => matrix.cells[i].pair) : undefined;
    const keys = [...new Set(indices.map((i) => slice[i].key))];
    if (!brush && drill && deeper) {
      navigate([...path, keys[0]]);
      return;
    }
    inspect(undefined);
    mode(false);
    choose(
      keys.length ? { source: spec.id, group: spec.group, keys, prefix: path, pairs } : undefined,
    );
    bus?.send({
      source: spec.id,
      event: brush ? 'brush' : 'pick',
      value: brush ? String(indices.length) : (keys[0] ?? ''),
      region:
        brush && !path.length
          ? { group: spec.group, keys: keys.filter((v): v is string => v != null) }
          : undefined,
    });
  }
  const active = owner ? selection.keys : [];
  if (secondary && rows.length === 1 && !owner && !selection?.source && !path.length) {
    const member = rows[0];
    const breakdown = deeper ? project(chart, [member.key], selection) : [];
    return (
      <aside className="scope-breakdown" data-testid="scope-breakdown">
        <h4>
          {name(member.key)} · {labels[1] ?? labels[0]}
        </h4>
        <p>
          {t(
            '当前只有一个分组，未计算组间占比。可重置筛选查看全部。',
            'One group in scope. Reset filters to compare shares.',
          )}
        </p>
        {breakdown.length > 0 && (
          <dl>
            {breakdown.map((r, i) => (
              <div key={i}>
                <dt>{name(r.key)}</dt>
                <dd>{r.value ?? '—'}</dd>
              </div>
            ))}
          </dl>
        )}
        {deeper && (
          <button className="ux-tool" onClick={() => navigate([member.key])}>
            {t('进入', 'Explore')} {name(member.key)} → {labels[1]}
          </button>
        )}
      </aside>
    );
  }
  return (
    <article
      data-testid="native-chart"
      data-guided={guided || undefined}
      data-composition={!!shares || undefined}
      data-at-root={(!owner && !path.length && !drill) || undefined}
      onContextMenu={(e) => {
        if (matrix || geo) return;
        const mark = (e.target as Element).closest('[data-mark]');
        if (!mark) return;
        e.preventDefault();
        inspect(Number(mark.getAttribute('data-mark')));
      }}
      className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto font-semibold text-slate-900">{spec.title}</h4>
        {!matrix && !geo && slice.length > 0 && (
          <button
            type="button"
            title={t('分析此图', 'Analyze chart')}
            className="ux-tool"
            aria-label={t('分析此图', 'Analyze chart')}
            onClick={() => inspect(-1)}
          >
            <Ellipsis size={15} />
          </button>
        )}
        {item !== undefined && (
          <Surface title={spec.title} onClose={() => inspect(undefined)}>
            <div className="ux-action-list">
              {item < 0 || !slice[item] ? (
                slice.map((r, i) => (
                  <button className="ux-tool" key={i} onClick={() => inspect(i)}>
                    {itemLabel(i)} · {r.value ?? '—'}
                  </button>
                ))
              ) : (
                <>
                  <strong>
                    {itemLabel(item)} · {slice[item].value ?? '—'}
                  </strong>
                  {deeper && (
                    <button
                      className="ux-tool"
                      onClick={() => navigate([...path, slice[item].key])}
                    >
                      {t('下钻至', 'Drill into')} {labels[path.length + 1]}
                    </button>
                  )}
                  <button
                    className="ux-tool"
                    onClick={() => {
                      mode(false);
                      choose({
                        source: spec.id,
                        group: spec.group,
                        keys: [slice[item].key],
                        prefix: path,
                      });
                      inspect(undefined);
                    }}
                  >
                    {t('仅联动此项', 'Link only this member')}
                  </button>
                  {rows.length > 1 && rows.length <= 250 && (
                    <button
                      className="ux-tool"
                      onClick={() => {
                        mode(false);
                        choose({
                          source: spec.id,
                          group: spec.group,
                          keys: rows.filter((r) => r.key !== slice[item].key).map((r) => r.key),
                          prefix: path,
                        });
                        inspect(undefined);
                      }}
                    >
                      {t('从联动图排除此项', 'Exclude from linked charts')}
                    </button>
                  )}
                  {!spec.channels?.toX && (
                    <Documents
                      title={spec.title}
                      scope={{ run, chart: spec.id, path: [...path, slice[item].key] }}
                    />
                  )}
                  <button className="ux-tool" onClick={() => inspect(-1)}>
                    {t('查看其他成员', 'Other members')}
                  </button>
                </>
              )}
            </div>
          </Surface>
        )}
        <button
          className={button}
          data-chart-download
          aria-label={t('导出图形 SVG', 'Export SVG')}
          disabled={!slice.length}
          onClick={(e) => {
            const svg = e.currentTarget
              .closest('article')
              ?.querySelector('svg[data-testid="native-plot"]')
              ?.cloneNode(true) as SVGElement | undefined;
            if (!svg) return;
            svg.setAttribute('width', '1200');
            svg.setAttribute('height', '572');
            svg.setAttribute('color', '#334155');
            const url = URL.createObjectURL(
              new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
            );
            const link = document.createElement('a');
            link.href = url;
            link.download = spec.id + '.svg';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
          }}
        >
          SVG ↓
        </button>
        {deeper && (
          <button
            className={drill ? 'report-action' : button}
            aria-pressed={drill}
            onClick={() => mode(!drill)}
          >
            {drill ? <MousePointer2 size={14} /> : <ArrowDownToLine size={14} />}{' '}
            {drill ? t('选择下钻项', 'Pick to drill') : t('下钻', 'Drill down')}
          </button>
        )}
        {!matrix &&
          !geo &&
          !spec.channels?.toX &&
          (!selection || !selection.keys.length || (owner && selection.keys.length === 1)) && (
            <Documents
              key={JSON.stringify([path, active])}
              title={spec.title}
              scope={{
                run,
                chart: spec.id,
                path: active.length === 1 ? [...path, active[0]] : path,
              }}
            />
          )}
        {deeper && active.length === 1 && (
          <button className={button} onClick={() => navigate([...path, active[0]])}>
            {t('进入', 'Explore')} {name(active[0])} → {labels[path.length + 1]}
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
        {(spec.levels.length > 1 || selection) && (
          <DrillPath
            steps={path.map(
              (k, i) =>
                layer(spec.regions ?? [], spec.levels, spec.levels[i]).find((r) => r.key === k)
                  ?.label ?? name(k),
            )}
            root={t('返回全部', 'All levels')}
            allowReset={!!selection}
            current={
              deeper
                ? (drill ? t('请选择图形', 'Select a mark') + ' · ' : '') +
                  labels[path.length] +
                  ' → ' +
                  labels[path.length + 1]
                : labels[path.length]
            }
            onGo={(i) => navigate(path.slice(0, i))}
          />
        )}
        <span>
          {labels[path.length]}
          {matrix ? ' × ' + labels[path.length + 1] : ''} · {matrix?.count ?? rows.length}{' '}
          {t('项', 'items')}
        </span>
        {owner && active.length > 0 && (
          <button
            data-testid="chart-selection"
            className="ml-auto max-w-[65%] truncate rounded bg-blue-50 px-2 py-1 text-blue-700"
            onClick={() => action([], true)}
          >
            {selection.pairs?.map((pair) => pair.map(name).join(' / ')).join('、') ??
              active.map(name).join('、')}{' '}
            ×
          </button>
        )}
      </div>
      {guided && rows.length === 1 && (
        <p className="one-member">
          {itemLabel(0)} · {rows[0].value ?? '—'} · {t('当前范围仅一项', 'One member in scope')}
        </p>
      )}
      <div className="aspect-[600/286]">
        <Plot
          directLabels={guided}
          memberColors={palette && slice.map((r) => palette.get(r.key) ?? spec.color)}
          matrix={matrix?.layout}
          labels={slice.map((r, i) => (regions ? (r.key ?? '') : itemLabel(i)))}
          series={[
            {
              color: spec.color,
              mark: shape,
              label: spec.title,
              values: slice.map((r) => r.value),
            },
          ]}
          legend={false}
          shape={shape}
          axes={slice.map((r) => r.axes)}
          goal={spec.goal}
          regions={regions}
          selected={slice.flatMap((r, i) => {
            const picked =
              matrix && owner && selection.pairs
                ? selection.pairs.some(([a, b]) => a === r.key && b === matrix.cells[i].pair[1])
                : active.includes(r.key);
            return picked ? [i] : [];
          })}
          onPick={(i) => action([i], false)}
          onBrush={(indices) => action(indices, true)}
        />
      </div>
      {geo && (
        <GeoSummary
          key={JSON.stringify([spec.id, path])}
          spec={spec}
          audit={geo}
          locate={(index) => {
            const key = rows[index].key;
            move(Math.floor(index / size));
            inspect(undefined);
            mode(false);
            choose({ source: spec.id, group: spec.group, keys: [key], prefix: path });
            bus?.send({ source: spec.id, event: 'pick', value: key ?? '' });
          }}
        />
      )}
      {missing.length > 0 && (
        <div
          role="status"
          data-testid="missing-boundaries"
          className="rounded bg-amber-50 px-2 py-1 text-xs break-words text-amber-900"
        >
          {t('未匹配边界', 'Unmatched boundaries')} · {missing.length} / {rows.length} ·{' '}
          {missing.slice(0, 5).map(name).join('、')}
          {missing.length > 5 ? '…' : ''}
        </div>
      )}
      {matrix && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="w-full">
            {t('灰格无记录，虚线为空值', 'Gray means absent, dashed means null')}
          </span>
          {(
            [
              [matrix.vertical, move, t('行', 'Rows')],
              [matrix.horizontal, moveColumn, t('列', 'Columns')],
            ] as const
          ).map(
            ([axis, setPage, title]) =>
              axis.pages > 1 && (
                <div key={title} className="flex items-center gap-1">
                  <button
                    className={button}
                    aria-label={title + t('上一页', ' previous')}
                    disabled={axis.current === 0}
                    onClick={() => setPage(axis.current - 1)}
                  >
                    ‹
                  </button>
                  {title} {axis.current + 1} / {axis.pages}
                  <button
                    className={button}
                    aria-label={title + t('下一页', ' next')}
                    disabled={axis.current + 1 >= axis.pages}
                    onClick={() => setPage(axis.current + 1)}
                  >
                    ›
                  </button>
                </div>
              ),
          )}
        </div>
      )}
      {rows.length > size && (
        <div className="flex items-center justify-end gap-2">
          <button className={button} disabled={!offset} onClick={() => move(offset / size - 1)}>
            {t('上一组', 'Previous')}
          </button>
          {offset / size + 1} / {Math.ceil(rows.length / size)}
          <button
            className={button}
            disabled={offset + size >= rows.length}
            onClick={() => move(offset / size + 1)}
          >
            {t('下一组', 'Next')}
          </button>
        </div>
      )}
      {glance && slice.length > 0 && slice.length <= (guided ? 9 : 4) && !geo && !matrix && (
        <dl className="reader-legend">
          {slice.map(({ value }, i) => (
            <div key={i}>
              <dt>
                {palette && <i aria-hidden style={{ background: palette.get(slice[i].key) }} />}
                {itemLabel(i)}
              </dt>
              <dd>
                {value ?? '—'}
                {shares && <span>{shares[i]}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <details className="text-xs text-slate-600">
        <summary className="cursor-pointer">{t('查看数值', 'Show values')}</summary>
        <div className="mt-2 grid max-h-44 gap-1 overflow-auto">
          {slice.map(({ key, value }, i) => (
            <button
              key={i}
              className="flex justify-between gap-3 rounded px-2 py-1 hover:bg-blue-50"
              onClick={() => action([i], false)}
            >
              <span className="truncate">
                {key && names.has(key) && names.get(key) !== key ? names.get(key) + ' · ' : ''}
                {itemLabel(i)}
                {spec.mark === 'flow' && (
                  <span className="ml-2">
                    {[slice[i].axes?.x ?? '—', slice[i].axes?.y ?? '—'].join(', ')} →{' '}
                    {[slice[i].axes?.toX ?? '—', slice[i].axes?.toY ?? '—'].join(', ')}
                  </span>
                )}
                {regions && (key === null || !names.has(key))
                  ? ' · ' + t('无边界', 'No boundary')
                  : ''}
              </span>
              <b>{value ?? '—'}</b>
            </button>
          ))}
        </div>
      </details>
    </article>
  );
}

export function ChartArea({
  initial,
  glance,
  scope,
  criteria,
  id,
  children,
  rotation,
}: {
  initial?: InitialBoard;
  glance?: boolean;
  scope: string;
  criteria?: string;
  rotation: Rotation;
  id: string;
  children: ReactNode;
}) {
  const { state, paused, pause, refresh } = useBoard(id, initial);
  const t = useLabel(),
    bus = useBus();
  const [frozen, mark] = useState<Selection>();
  const [links, set] = useState<Record<string, Selection | undefined>>({});
  const [reset, clear] = useState(0);
  const reader = !!useContext(Continuity);
  const [stack, history] = useState<Links[]>([]);
  const [stage, present] = useState(false);
  const [showCards, cards] = useState(true);
  function update(next: Links) {
    history((old) => [...old.slice(-19), links]);
    set(next);
  }
  useEffect(() => {
    if (!stage) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        present(false);
      }
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [stage]);
  const dash = bus?.panel.dashboard;
  const input = dash && bus?.state.values[dash.parameter];
  const revision = JSON.stringify([input, bus?.state.external]);
  const [last, save] = useState(revision);
  if (last !== revision) {
    save(revision);
    history([]);
    set({});
    clear((n) => n + 1);
  }
  const board = state.board;
  const scene = useContext(SceneContext);
  const live = scene?.live;
  const pending = useRef(scene?.pending.charts);
  useEffect(() => {
    if (!live || !board || !pending.current?.length) return;
    const restored = readView(
      JSON.stringify({ scope, selections: pending.current }),
      scope,
      board.charts,
    );
    pending.current = undefined;
    if (scene) delete scene.pending.charts;
    if (restored) set(restored);
    else scene?.reject();
  }, [live, board, scope, scene]);
  useEffect(() => {
    if (!live || !board) return;
    live.charts = Object.values(links).filter((s): s is Selection => !!s);
    return () => {
      delete live.charts;
    };
  }, [links, live, board]);
  const [original, setOriginal] = useState(false);
  const first = board?.charts[0];
  const simple = !!(
    reader &&
    glance &&
    !stage &&
    board &&
    !board.stage &&
    first &&
    board.charts.every(
      (c) => ['line', 'area', 'bar', 'pie', 'donut'].includes(c.spec.mark) && !c.spec.channels,
    )
  );
  const paired = simple && overview(board?.charts ?? []);
  const guided = simple && !original;
  const condensed =
    paired &&
    guided &&
    (!board?.charts[2] || links[board.charts[2].spec.group]?.source !== board.charts[2].spec.id);

  const incoming = bus?.state.region;
  const externalFor = (group: string) =>
    incoming?.group === group && incoming.keys.length
      ? { source: '', keys: incoming.keys, prefix: [], group }
      : dash?.group === group && typeof input === 'string' && input
        ? { source: '', keys: [input], prefix: [], group }
        : undefined;
  useConditions(board && !state.error ? chartConditions(board.charts, links) : []);

  return (
    <Frozen.Provider value={{ selection: frozen, choose: mark }}>
      {state.error ? (
        <div role="alert" className="mb-3 flex items-center gap-3 rounded bg-amber-50 p-3">
          {t(
            '实时图表不可用，请核对权限或数据量',
            'Live charts unavailable. Check access or data volume.',
          )}
          <button className={button} onClick={refresh}>
            {t('重试', 'Retry')}
          </button>
        </div>
      ) : (
        board &&
        board.charts.length > 0 && (
          <section
            data-testid="native-board"
            data-brief={simple ? true : undefined}
            data-paired={condensed || undefined}
            data-presentation={stage || undefined}
            className="mb-4 space-y-3 rounded-xl border bg-slate-50 p-3 print:hidden"
          >
            <div className="flex flex-wrap items-center gap-2">
              {simple && (
                <button
                  type="button"
                  className="ux-tool"
                  data-testid="chart-layout"
                  aria-pressed={original}
                  onClick={() => setOriginal(!original)}
                >
                  {original ? t('返回概览', 'Overview') : t('查看原图', 'Original charts')}
                </button>
              )}
              <b>{t('实时图表', 'Live charts')}</b>
              <span className="mr-auto text-xs text-slate-500">
                {state.stamp?.toLocaleTimeString()} ·{' '}
                {t(
                  '点选或拖框联动，封存页保持原值',
                  'Click or brush to link. Sealed pages stay fixed.',
                )}
              </span>
              {reader && (
                <>
                  {stack.length > 0 && (
                    <button
                      data-essential
                      className="ux-tool"
                      onClick={() => {
                        set(stack[stack.length - 1]);
                        history(stack.slice(0, -1));
                      }}
                    >
                      <Undo2 size={14} />
                      {t('上一步', 'Undo selection')}
                    </button>
                  )}
                  <button
                    className="ux-tool"
                    aria-pressed={showCards}
                    onClick={() => cards(!showCards)}
                  >
                    {t('指标摘要', 'Highlights')}
                  </button>
                  <ViewTools
                    criteria={criteria}
                    scope={scope}
                    charts={board.charts}
                    links={links}
                    apply={update}
                  />
                  <button className="ux-tool" aria-pressed={stage} onClick={() => present(!stage)}>
                    {stage ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    {stage ? t('退出演示', 'Exit presentation') : t('演示模式', 'Present')}
                  </button>
                </>
              )}
              {board.refreshSeconds > 0 && (
                <button className={button} onClick={() => pause(!paused)}>
                  {paused ? t('恢复刷新', 'Resume') : t('暂停刷新', 'Pause')} ·{' '}
                  {board.refreshSeconds}s
                </button>
              )}
              <button data-essential className={button} disabled={state.busy} onClick={refresh}>
                <RefreshCw size={14} />
                {t('刷新图表', 'Refresh charts')}
              </button>
              <button
                data-essential={
                  !!(Object.values(links).some(Boolean) || incoming?.keys.length) || undefined
                }
                className={button}
                onClick={() => {
                  update({});
                  clear((n) => n + 1);
                  mark(undefined);
                  bus?.clearRegion();
                }}
              >
                <RotateCcw size={14} />
                {t('清除联动', 'Clear links')}
              </button>
            </div>
            {reader && first && showCards && (
              <MetricReview
                charts={board.charts}
                selected={(group) => links[group] ?? externalFor(group)}
              />
            )}
            <StageView stage={board.stage} rotation={rotation}>
              {(
                board.stage?.items.map((f) => board.charts.find((c) => c.spec.id === f.id)!) ??
                (condensed ? board.charts.slice(0, 2) : board.charts)
              ).map((c) => {
                const group = c.spec.group;
                const external = externalFor(group);
                return (
                  <Tile
                    key={c.spec.id}
                    run={id}
                    chart={c}
                    secondary={condensed && c !== first}
                    guided={guided}
                    glance={glance && !board.stage}
                    reset={reset}
                    selection={links[group] ?? external}
                    choose={(s) => update({ ...links, [group]: s })}
                  />
                );
              })}
            </StageView>
            <Pivot scope={scope} charts={board.charts} />
          </section>
        )
      )}
      {children}
    </Frozen.Provider>
  );
}
