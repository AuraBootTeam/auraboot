import { uid } from './grid/commands';
import type { Block, BlockReport, CellGridReport, Dataset, Series, Column } from './report';
export function series(measure: string, i: number): Series {
  return {
    measure,
    mark: 'bar',
    axis: 'left',
    color: ['#2563EB', '#0D9488', '#D97706', '#9333EA'][i % 4],
  };
}
// Keep the raw value for calculations. Constrain only the printed representation.
export function tableColumn(ds: Dataset, field: string): Column {
  const f = ds.fields.find((x) => x.id === field)!;
  const column = { field, label: f.label };
  return ds.source.kind === 'shared' && f.type === 'decimal'
    ? { ...column, format: { kind: 'number', scale: 2 } }
    : column;
}
export function makeBlock(
  doc: BlockReport,
  kind: Block['kind'],
  ds: Dataset = doc.datasets[0],
): Block {
  const id = uid();
  const dataset = ds.id;
  const measures = doc.measures.filter((m) => m.dataset === dataset).map((m) => m.id);
  const category = ds.grain[0] ?? ds.fields[0].id;
  const table = { id, dataset, repeatHeader: true, grandTotal: true };
  switch (kind) {
    case 'pageBreak':
      return { id, kind };
    case 'richText':
      return { id, kind, runs: [{ text: doc.title }] };
    case 'cards':
      return {
        id,
        kind,
        dataset,
        columns: Math.min(3, measures.length) || 1,
        measures: measures.slice(0, 3),
      };
    case 'table':
      return {
        ...table,
        kind,
        columns: ds.fields
          .slice(0, ds.source.kind === 'shared' ? 12 : 8)
          .map((f) => tableColumn(ds, f.id)),
        totals: measures.slice(0, 3),
      };
    case 'chart':
      return {
        id,
        kind,
        dataset,
        category,
        shape: 'cartesian',
        series: measures.slice(0, 1).map(series),
        heightMm: 60,
        legend: true,
      };
    case 'crossTab':
      return {
        ...table,
        kind,
        rows: [category],
        columns: [ds.fields.find((f) => f.id !== category)?.id ?? category],
        measures: measures.slice(0, 1),
        rowTotals: true,
        columnTotals: true,
      };
    case 'groupedTable':
      return {
        ...table,
        kind,
        groups: [{ field: category, subtotal: true }],
        measures: measures.slice(0, 3),
      };
    case 'watermark':
      return { id, kind, text: doc.title, opacity: 0.08, degrees: -30, repeat: true };
    case 'barcode':
      return {
        id,
        kind,
        symbology: 'code128',
        value: { kind: 'literal', value: 'REPORT' },
        widthMm: 55,
        heightMm: 14,
        showText: true,
      };
  }
}
export function newBlockReport(grid: CellGridReport): BlockReport {
  const doc: BlockReport = { ...grid, measures: [], layout: { kind: 'block', blocks: [] } };
  const ds = grid.datasets[0];
  for (const f of ds.fields)
    if (['decimal', 'integer'].includes(f.type))
      doc.measures.push({
        id: uid(),
        label: f.label,
        dataset: ds.id,
        kind: 'aggregate',
        field: f.id,
        op: 'sum',
        format: { kind: 'number', scale: 2, grouping: true },
      });
  if (doc.measures.length < 256)
    doc.measures.push({
      id: uid(),
      label: grid.policy.locale.startsWith('zh') ? '记录数' : 'Rows',
      dataset: ds.id,
      kind: 'countRows',
      format: { kind: 'number', scale: 0 },
    });
  doc.layout.blocks.push(
    {
      ...makeBlock(doc, 'richText'),
      kind: 'richText',
      style: 'title',
      runs: [{ text: doc.title }],
    },
    makeBlock(doc, 'table'),
  );
  if (ds.source.kind === 'shared') {
    const key = ds.grain[0];
    for (let start = 12; start < ds.fields.length; start += 11) {
      const block = makeBlock(doc, 'table');
      if (block.kind !== 'table') break;
      const ids = ds.fields.slice(start, start + 11).map((f) => f.id);
      if (key && !ids.includes(key)) ids.unshift(key);
      block.columns = ids.map((id) => tableColumn(ds, id));
      block.totals = [];
      block.grandTotal = false;
      doc.layout.blocks.push(block);
    }
  }
  return doc;
}
