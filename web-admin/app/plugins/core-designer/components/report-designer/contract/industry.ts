import { shared, type Revision, type Inspection } from './catalog';
import { blank, write } from './grid/commands';
import { newBlockReport, makeBlock } from './blockCommands';
import type { ReportDocument, Measure } from './report';

export const industries = [
  ['finance', '财务', 'Finance', '科目发生额', 'Account movement', 'sum', true],
  ['sales', '销售', 'Sales', '区域销售额', 'Regional revenue', 'sum', false],
  [
    'purchase',
    '采购',
    'Purchasing',
    '供应商平均订单金额',
    'Average order by supplier',
    'avg',
    false,
  ],
  ['inventory', '库存', 'Inventory', '仓库库存量', 'Stock by warehouse', 'sum', true],
  ['people', '人力', 'People', '部门加班峰值', 'Peak overtime by department', 'max', true],
  ['project', '项目', 'Projects', '项目最低进度', 'Minimum project progress', 'min', false],
] as const;
export type Industry = (typeof industries)[number];
export type Mapping = { dimension: string; metric: string };
export function eligible(r: Inspection) {
  return r.fields.filter((f) => ['integer', 'decimal'].includes(f.type) && !r.grain.includes(f.id));
}

export function template(
  v: Revision,
  r: Inspection,
  spec: Industry,
  m: Mapping,
  zh: boolean,
  grid: boolean = spec[6],
): ReportDocument {
  return aggregateReport(v, r, m, zh, grid, spec[zh ? 3 : 4], spec[5]);
}

export function aggregateReport(
  v: Revision,
  r: Inspection,
  m: Mapping,
  zh: boolean,
  grid: boolean,
  title: string,
  op: Industry[5],
): ReportDocument {
  const dim = r.fields.find((f) => f.id === m.dimension && r.grain.includes(f.id));
  const metric = eligible(r).find((f) => f.id === m.metric);
  if (!dim || !metric || r.issues.length || !['PUBLISH', 'ROLLBACK'].includes(v.action))
    throw Error('TEMPLATE_BINDING');
  const ds = shared(v, r);

  const doc = blank(title, ds);
  const measure: Measure = {
    kind: 'aggregate',
    op,
    id: 'indicator',
    dataset: ds.id,
    field: metric.id,
    label: title,
    format: { kind: 'number', scale: 2, grouping: true },
  };
  const count: Measure = {
    kind: 'countRows',
    id: 'entries',
    label: zh ? '记录数' : 'Rows',
    dataset: ds.id,
    format: { kind: 'number', scale: 0 },
  };
  if (!grid) {
    const block = newBlockReport(doc);
    block.measures = [measure, count];
    const chart = makeBlock(block, 'chart');
    if (chart.kind === 'chart') chart.category = dim.id;
    const groups = makeBlock(block, 'groupedTable');
    if (groups.kind === 'groupedTable') groups.groups = [{ field: dim.id, subtotal: true }];
    block.layout.blocks = [block.layout.blocks[0], makeBlock(block, 'cards'), chart, groups];
    return block;
  }
  doc.measures = [measure, count];
  const g = doc.layout;
  g.rows = g.rows.slice(0, 3);
  g.columns = g.columns.slice(0, 3);
  g.columns.forEach((c) => (c.widthMm = 65));
  g.repeatHeaderRows = 1;
  g.freeze = { rows: 1, columns: 1 };
  [dim.label, title, count.label].forEach((text, c) => {
    write(g, { r: 0, c }, { kind: 'text', text }).style = 'header';
  });
  write(g, { r: 1, c: 0 }, { kind: 'dimension', field: dim.id, expand: 'down', order: 'source' });
  write(g, { r: 2, c: 0 }, { kind: 'text', text: zh ? '全部记录' : 'All records' }).style = 'total';
  for (const [i, item] of doc.measures.entries()) {
    write(g, { r: 1, c: i + 1 }, { kind: 'measure', measure: item.id });
    const total = write(g, { r: 2, c: i + 1 }, { kind: 'measure', measure: item.id });
    total.style = 'total';
  }
  return doc;
}
