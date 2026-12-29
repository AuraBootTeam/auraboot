import { DrillPath, Documents } from '../DrillPath';
import type { InitialBoard } from '../grid/dashboardPreview';
import { GeoSummary } from './GeoSummary';
import { mapView } from './geoAudit';
import { heatPage } from './heatmap';
import { layer, layerRows } from './layers';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { request } from '../../services/reportDesignerService';
import { useBus } from '../panel/Panel';
import { useLabel, buttonClass } from '../grid/GridSetup';
import { Plot } from './Plot';
import { project, type Chart, type Key, type Selection, type Board } from './model';
import { RefreshCw, MousePointer2, ArrowDownToLine, RotateCcw } from 'lucide-react';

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
}: { run: string; chart: Chart; reset: number; glance?: boolean } & Link) {
  const bus = useBus(),
    t = useLabel();
  const { spec, labels } = chart;
  const [drill, mode] = useState(false);
  const [prefix, go] = useState<Key[]>([]);
  const [page, move] = useState(0);
  const [columnPage, moveColumn] = useState(0);
  const [seen, remember] = useState(reset);
  if (reset !== seen) {
    remember(reset);
    go([]);
    move(0);
    moveColumn(0);
    mode(false);
  }
  const owner = selection?.source === spec.id;
  const path = owner ? prefix : selection ? selection.prefix.slice(0, spec.levels.length - 1) : [];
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
    go(keys);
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
    go(path);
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
  return (
    <article
      data-testid="native-chart"
      className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto font-semibold text-slate-900">{spec.title}</h4>
        <button
          className={button}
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
      <div className="aspect-[600/286]">
        <Plot
          matrix={matrix?.layout}
          labels={slice.map((r, i) => (regions ? (r.key ?? '') : itemLabel(i)))}
          series={[
            {
              color: spec.color,
              mark: spec.mark,
              label: spec.title,
              values: slice.map((r) => r.value),
            },
          ]}
          legend={false}
          shape={spec.mark}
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
            go(path);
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
      {glance && slice.length > 0 && slice.length <= 4 && !geo && !matrix && (
        <dl className="reader-legend">
          {slice.map(({ value }, i) => (
            <div key={i}>
              <dt>{itemLabel(i)}</dt>
              <dd>{value ?? '—'}</dd>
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
  id,
  children,
  rotation,
}: {
  initial?: InitialBoard;
  glance?: boolean;
  scope: string;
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
  const dash = bus?.panel.dashboard;
  const input = dash && bus?.state.values[dash.parameter];
  const revision = JSON.stringify([input, bus?.state.external]);
  const [last, save] = useState(revision);
  if (last !== revision) {
    save(revision);
    set({});
    clear((n) => n + 1);
  }
  const board = state.board;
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
            className="mb-4 space-y-3 rounded-xl border bg-slate-50 p-3 print:hidden"
          >
            <div className="flex flex-wrap items-center gap-2">
              <b>{t('实时图表', 'Live charts')}</b>
              <span className="mr-auto text-xs text-slate-500">
                {state.stamp?.toLocaleTimeString()} ·{' '}
                {t(
                  '点选或拖框联动，封存页保持原值',
                  'Click or brush to link. Sealed pages stay fixed.',
                )}
              </span>
              {board.refreshSeconds > 0 && (
                <button className={button} onClick={() => pause(!paused)}>
                  {paused ? t('恢复刷新', 'Resume') : t('暂停刷新', 'Pause')} ·{' '}
                  {board.refreshSeconds}s
                </button>
              )}
              <button className={button} disabled={state.busy} onClick={refresh}>
                <RefreshCw size={14} />
                {t('刷新图表', 'Refresh charts')}
              </button>
              <button
                className={button}
                onClick={() => {
                  set({});
                  clear((n) => n + 1);
                  mark(undefined);
                  bus?.clearRegion();
                }}
              >
                <RotateCcw size={14} />
                {t('清除联动', 'Clear links')}
              </button>
            </div>
            <StageView stage={board.stage} rotation={rotation}>
              {(
                board.stage?.items.map((f) => board.charts.find((c) => c.spec.id === f.id)!) ??
                board.charts
              ).map((c) => {
                const group = c.spec.group;
                const incoming = bus?.state.region;
                const external =
                  incoming?.group === group && incoming.keys.length
                    ? { source: '', keys: incoming.keys, prefix: [], group }
                    : dash?.group === group && typeof input === 'string' && input
                      ? { source: '', keys: [input], prefix: [], group }
                      : undefined;
                return (
                  <Tile
                    key={c.spec.id}
                    run={id}
                    chart={c}
                    glance={glance && !board.stage}
                    reset={reset}
                    selection={links[group] ?? external}
                    choose={(s) => set((old) => ({ ...old, [group]: s }))}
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
