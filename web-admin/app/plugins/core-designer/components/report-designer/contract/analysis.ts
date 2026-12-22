import { analysisPresentation } from '~/framework/smart/charts/analysis-chart';
import type { ChartSpec } from '~/framework/smart/charts/chart-spec';
import { blank, write } from './grid/commands';
import type { Block, Dataset, ReportDocument } from './report';
import type { Analysis } from './analysisBinding';

// Match BlockGraphics at the generated 60 mm (360 px) height. Bound by
// the query limit so a later refresh cannot overflow a previously valid chart.
export function fitsAnalysisPaper(chart: ChartSpec, limit: number) {
  const { mark, legend } = analysisPresentation(chart);
  if (mark === 'pie' || mark === 'donut') return limit <= 14;
  if (mark === 'horizontalBar') return limit <= (legend ? 27 : 30);
  return mark !== 'table' && limit <= 80;
}

export function analysisReport(
  binding: Analysis,
  labels: Record<string, string>,
  title: string,
  mode: 'block' | 'cellGrid',
  chart: ChartSpec,
  position: string,
  note: string,
): ReportDocument {
  const { analysisId, query, columns } = binding;
  const dims = query.dimensions?.length ?? 0;
  const dataset = 'analysis';
  const ds: Dataset = {
    id: dataset,
    source: { kind: 'analysis', analysisId, query },
    grain: ['position'],
    filters: [],
    orderBy: [{ field: 'position', direction: 'asc' }],
    fields: [
      { id: 'position', type: 'integer', nullable: false, label: position },
      ...columns.map((key, i) => ({
        id: 'value' + (i + 1),
        label: (labels[key] || key).slice(0, 100),
        type: i < dims ? ('string' as const) : ('decimal' as const),
        nullable: true,
      })),
    ],
  };
  const doc = blank(title, ds);
  if (note.trim()) doc.description = note.trim();
  // Each ordinal identifies a single BI aggregate. Do not sum ratios or averages.
  doc.measures = ds.fields.slice(dims + 1).map((f, i) => ({
    kind: 'aggregate',
    id: 'metric' + i,
    label: f.label,
    field: f.id,
    dataset,
    op: 'max',
    format: { kind: 'number', scale: query.metrics[i].aggregation.startsWith('count') ? 0 : 2 },
  }));
  const { mark, colors, legend } = analysisPresentation(chart);
  const slices = mark === 'pie' || mark === 'donut';
  const drawable =
    mark !== 'table' &&
    dims === 1 &&
    doc.measures.length <= 6 &&
    (!slices || doc.measures.length === 1);
  if (drawable)
    doc.charts = doc.measures.map((m, i) => ({
      id: 'trend' + i,
      title: m.label,
      dataset,
      levels: ['value1'],
      field: 'value' + (i + 2),
      aggregate: 'max',
      mark,
      color: colors[i % colors.length],
      group: chart.interaction?.linkage?.groupId ?? 'analysis',
    }));
  if (mode === 'block') {
    const blocks: Block[] = [];
    if (drawable && fitsAnalysisPaper(chart, query.limit)) {
      blocks.push({
        kind: 'chart',
        id: 'overview',
        dataset,
        category: 'value1',
        heightMm: 60,
        legend,
        shape: mark === 'horizontalBar' || mark === 'pie' || mark === 'donut' ? mark : 'cartesian',
        series: doc.measures.map((m, i) => ({
          measure: m.id,
          axis: 'left',
          color: colors[i % colors.length],
          mark: slices ? 'slice' : mark === 'area' || mark === 'line' ? mark : 'bar',
        })),
      });
    }
    blocks.push({
      kind: 'table',
      id: 'results',
      title,
      dataset,
      repeatHeader: true,
      grandTotal: false,
      totals: [],
      columns: ds.fields
        .slice(1)
        .map((f, i) => ({ field: f.id, label: f.label, format: doc.measures[i - dims]?.format })),
    });
    return { ...doc, layout: { kind: 'block', blocks } };
  }
  const grid = doc.layout;
  grid.columns = ds.fields.map((_, i) => ({
    id: 'c' + (i + 1),
    widthMm: i === 0 ? 16 : Math.max(14, Math.min(95, Math.floor(254 / columns.length))),
  }));
  grid.rows = grid.rows.slice(0, 2);
  grid.repeatHeaderRows = 1;
  grid.freeze = { rows: 1, columns: 1 };
  ds.fields.forEach((f, c) => {
    write(grid, { r: 0, c }, { kind: 'text', text: f.label }).style = 'header';
    const m = doc.measures[c - dims - 1];
    const cell = write(
      grid,
      { r: 1, c },
      m
        ? { kind: 'measure', measure: m.id }
        : { kind: 'dimension', field: f.id, expand: 'down', order: 'source' },
    );
    if (c) cell.scope.left = { mode: 'explicit', cell: grid.cells[1].id };
    if (m) cell.format = m.format;
  });
  return doc;
}
