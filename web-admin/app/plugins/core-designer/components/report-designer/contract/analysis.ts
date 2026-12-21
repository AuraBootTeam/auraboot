import { blank, write } from './grid/commands';
import type { Block, Dataset, ReportDocument } from './report';
import type { Analysis } from './analysisBinding';

export function analysisReport(
  binding: Analysis,
  labels: Record<string, string>,
  title: string,
  mode: 'block' | 'cellGrid',
  chart: string,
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
  if (mode === 'block') {
    const blocks: Block[] = [];
    if (
      dims === 1 &&
      ['bar', 'pie', 'line'].includes(chart) &&
      doc.measures.length <= 6 &&
      (chart !== 'pie' || doc.measures.length === 1)
    ) {
      blocks.push({
        kind: 'chart',
        id: 'overview',
        dataset,
        category: 'value1',
        heightMm: 60,
        legend: true,
        shape: chart === 'pie' ? 'pie' : 'cartesian',
        series: doc.measures.map((m, i) => ({
          measure: m.id,
          axis: 'left',
          color: ['#2563EB', '#0D9488', '#DB2777', '#D97706', '#7C3AED', '#334155'][i],
          mark: chart === 'pie' ? 'slice' : chart === 'line' ? 'line' : 'bar',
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
