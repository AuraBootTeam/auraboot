import { Plot } from '../charts/Plot';
import { chartVector } from './chartVector';
import type { Snapshot } from './localTrial';
import type { GridChart } from '../report';
import type { Coordinates, Point } from './coordinates';
import { useLabel } from './GridSetup';

export function ChartAnchor({
  idx,
  p,
  local,
  selected,
  chart,
  id,
}: {
  idx: Coordinates;
  p: Point;
  selected: boolean;
  local: Snapshot;
  chart: GridChart;
  id: string;
}) {
  const t = useLabel();
  const f = chart.floating;
  function value(id: string) {
    const result = local.values.get(id);
    if (result?.kind === 'text' || result?.kind === 'number') return result.value;
    const c = idx.byId(id).content;
    return c.kind === 'text' ? c.text : c.kind === 'number' ? c.value : null;
  }
  const labels = chartVector(idx, chart.category, chart.categoryEnd).map(
    (k) => value(k) ?? idx.label(k),
  );
  const series = chart.series.map((s) => ({
    ...s,
    values: chartVector(idx, s.source, s.end).map((k) => value(k)),
  }));
  const drawable =
    series.every((s) => s.values.every((v) => v == null || Number.isFinite(Number(v)))) &&
    series.some((s) => s.values.some((v) => v != null)) &&
    (!chart.stack || chart.stack === 'none');
  const width = f
    ? idx.grid.columns.slice(p.c, p.c + f.columns).reduce((sum, c) => sum + c.widthMm, 0) + 'mm'
    : '100%';
  const height = f
    ? idx.grid.rows.slice(p.r, p.r + f.rows).reduce((sum, r) => sum + r.heightMm, 0) + 'mm'
    : '100%';
  const title =
    (chart.title ?? '') +
    (chart.titleCell ? (value(chart.titleCell) ?? idx.label(chart.titleCell)) : '');
  function handle(move: boolean) {
    if (!f) return null;
    return (
      <span
        draggable
        onPointerDown={(e) => e.stopPropagation()}
        onDragStart={(e) =>
          e.dataTransfer.setData('application/x-grid-chart', (move ? 'm' : 's') + id)
        }
        className={
          'pointer-events-auto absolute rounded bg-blue-100 px-1 text-xs text-blue-900 ' +
          (move ? 'top-0 left-0 cursor-grab' : 'right-0 bottom-0 cursor-se-resize')
        }
        title={move ? t('移动图表', 'Move chart') : t('缩放图表', 'Resize chart')}
      >
        {move ? '⠿' : f.columns + '×' + f.rows + '↘'}
      </span>
    );
  }
  return (
    <div
      data-testid="grid-chart-anchor"
      className="pointer-events-none absolute top-0 left-0 flex flex-col overflow-hidden rounded border border-blue-300 bg-white text-xs font-normal text-slate-800"
      style={{
        width,
        height,
        zIndex: f?.layer ?? 0,
        outline: f && selected ? '2px solid #2563eb' : undefined,
      }}
    >
      <div
        title={
          f
            ? t(
                '按住 Ctrl 或 ⌘ 点击标题可多选，拖动左上角一起移动',
                'Ctrl or ⌘ click titles to select charts. Drag the top left handle to move together.',
              )
            : undefined
        }
        className={
          (f ? 'pointer-events-auto cursor-pointer ' : '') +
          'truncate bg-blue-50 px-5 text-center font-semibold text-blue-800'
        }
      >
        {title || t('图表', 'Chart')}
      </div>
      <div className="min-h-0 flex-1">
        {drawable ? (
          <Plot labels={labels} series={series} shape="cartesian" legend />
        ) : (
          <div className="flex h-full flex-wrap items-center justify-center gap-2 text-slate-500">
            {chart.series.map((s, i) => (
              <span key={i} style={{ color: s.color }}>
                {s.label} · {idx.label(s.source)}
              </span>
            ))}
            {t('分页预览查看计算结果', 'Open paper preview for computed values')}
          </div>
        )}
      </div>
      {handle(true)}
      {handle(false)}
    </div>
  );
}
