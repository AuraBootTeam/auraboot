import { paperSize } from './paperSize';
import type { ChartBlock, ReportDocument, GridLayout, Page } from './report';

export type OutputChart = {
  title: string;
  mode: 'image' | 'native' | 'detail' | 'blocked';
  reason: 'capacity' | 'missing' | 'interactive' | '';
};

export function capacity(mark: string, legend: boolean, height = 60, width = 273) {
  const h = Math.floor(height * 6);
  const w = Math.floor(width * 6);
  if (h < 140 || w < 320) return 0;
  if (mark === 'pie' || mark === 'donut')
    return legend ? Math.min(80, Math.floor((h - 10) / 24)) : 80;
  if (mark === 'horizontalBar') return Math.min(80, Math.floor((h - (legend ? 86 : 55)) / 10));
  return Math.min(80, Math.floor((w - 220) / 10));
}

export function blockSources(doc: ReportDocument) {
  if (doc.layout.kind !== 'block') return [];
  return doc.layout.blocks.flatMap((b) => {
    if (b.kind !== 'table') return [];
    const ds = doc.datasets.find((d) => d.id === b.dataset);
    return b.columns.flatMap((c) => {
      const f = ds?.fields.find((x) => x.id === c.field);
      return f && ['integer', 'decimal'].includes(f.type) && c.format?.kind !== 'percent'
        ? [{ id: b.id + ':' + c.field, label: (b.title || b.id) + ' · ' + c.label }]
        : [];
    });
  });
}

export function amountCells(g: GridLayout) {
  const rows = new Set(g.rows.slice(g.repeatHeaderRows).map((r) => r.id));
  return g.cells.filter(
    (c) =>
      rows.has(c.row) &&
      ['formula', 'detailAggregate', 'measure'].includes(c.content.kind) &&
      c.format?.kind !== 'percent',
  );
}

export function inspectOutput(doc: ReportDocument) {
  const charts: OutputChart[] = [];
  const width = paperSize(doc.page)[0] - doc.page.marginMm.left - doc.page.marginMm.right;
  const blocks: ChartBlock[] = [];
  const limits = new Map(
    doc.datasets.map((ds) => [ds.id, ds.source.kind === 'analysis' ? ds.source.query.limit : 1]),
  );
  const missing: string[] = [];
  function checkSheet(layout: GridLayout, page: Page) {
    if (page.subtotalSource && !amountCells(layout).some((c) => c.id === page.subtotalSource))
      missing.push(layout.sheet?.name ?? '');
    for (const c of layout.cells)
      if (c.chart) charts.push({ title: c.chart.title || c.id, mode: 'native', reason: '' });
  }
  if (doc.layout.kind === 'cellGrid') {
    checkSheet(doc.layout, doc.page);
    for (const tab of doc.layout.tabs ?? []) checkSheet(tab.layout, tab.page);
  } else {
    if (doc.page.subtotalSource && !blockSources(doc).some((c) => c.id === doc.page.subtotalSource))
      missing.push('');
    for (const b of doc.layout.blocks)
      if (b.kind === 'chart') {
        blocks.push(b);
        const over = (limits.get(b.dataset) ?? 0) > capacity(b.shape, b.legend, b.heightMm, width);
        charts.push({
          title: b.title || b.id,
          mode: over ? 'blocked' : 'image',
          reason: over ? 'capacity' : '',
        });
      }
  }
  for (const live of doc.charts ?? []) {
    const matched = blocks.some(
      (b) =>
        b.dataset === live.dataset &&
        b.category === live.levels[0] &&
        b.series.some((s) => {
          const m = doc.measures.find((x) => x.id === s.measure);
          return (
            m?.kind === 'aggregate' &&
            m.field === live.field &&
            m.op === live.aggregate &&
            live.mark === (b.shape === 'cartesian' ? s.mark : b.shape)
          );
        }),
    );
    if (!matched)
      charts.push({
        title: live.title,
        mode: 'detail',
        reason:
          (limits.get(live.dataset) ?? 0) > capacity(live.mark, true, 60, width) ? 'capacity' : 'interactive',
      });
  }
  const blocked =
    missing.length > 0 ||
    charts.some((c) => c.mode === 'blocked') ||
    (!!doc.page.requireCharts && (!charts.length || charts.some((c) => c.mode === 'detail')));
  return { charts, missing, blocked };
}
