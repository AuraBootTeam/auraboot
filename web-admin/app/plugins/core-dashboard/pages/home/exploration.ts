import { z } from 'zod';
import {
  blank,
  write,
} from '~/plugins/core-designer/components/report-designer/contract/grid/commands';
import {
  operands,
  validFormula,
} from '~/plugins/core-designer/components/report-designer/contract/modeling';
import type {
  Dataset,
  Measure,
  MetricExpr,
  BlockReport,
  Scalar,
} from '~/plugins/core-designer/components/report-designer/contract/report';

const name = z.string().trim().min(1).max(128);
const metric = {
  id: name,
  label: name,
  dataset: name,
  format: z.object({
    kind: z.enum(['number', 'percent']),
    scale: z.number().int().min(0).max(12).optional(),
  }),
};
const schema = z.object({
  title: name,
  ds: z.object({
    id: name,
    source: z.union([
      z.object({ kind: z.literal('model'), modelCode: name }),
      z.object({ kind: z.literal('shared'), code: name, version: z.number().int().positive() }),
    ]),
    fields: z
      .array(
        z.object({
          id: name,
          label: name,
          type: z.enum(['string', 'date', 'boolean', 'integer', 'decimal']),
          nullable: z.boolean(),
          displayField: name.optional(),
        }),
      )
      .min(1),
    grain: z.array(name).min(1),
    filters: z.array(
      z.object({
        field: name,
        operator: z.enum(['eq', 'gt', 'ge', 'le', 'lt', 'ne']),
        missing: z.literal('reject'),
        value: z.object({
          kind: z.literal('literal'),
          value: z.union([z.string(), z.number(), z.boolean()]),
        }),
      }),
    ),
    orderBy: z.array(z.object({ field: name, direction: z.enum(['asc', 'desc']) })),
  }),
  rows: z.array(name),
  columns: z.array(name),
  measures: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          ...metric,
          kind: z.literal('aggregate'),
          op: z.enum(['sum', 'count', 'avg', 'min', 'max']),
          field: name,
        }),
        z.object({ ...metric, kind: z.literal('countRows') }),
        z.object({
          ...metric,
          kind: z.literal('derived'),
          expr: z.custom<MetricExpr>((v) => !!v && typeof v === 'object'),
        }),
      ]),
    )
    .min(1)
    .max(8),
  sort: z.enum(['source', 'asc', 'desc']),
  rank: name.optional(),
  top: z.number().int().min(0).max(10000),
  view: z.enum(['table', 'bar', 'line']),
});
export type Plan = Omit<z.infer<typeof schema>, 'ds' | 'measures'> & {
  ds: Dataset;
  measures: Measure[];
};
export type Group = { key: (Scalar | null)[]; values: Record<string, number | null> };
export type Result = {
  digest?: string;
  sources?: { id: string; strategy: string; rows: number }[];
  groups: Group[];
  totals: Group['values'];
};
export function start(title: string, ds: Dataset): Plan {
  return { title, ds, rows: [], columns: [], measures: [], sort: 'source', top: 0, view: 'table' };
}
export function dimensions(p: Plan) {
  return [...p.rows, ...p.columns];
}
export function plan(input: unknown): Plan {
  const p = schema.parse(input);
  const axes = dimensions(p),
    fields = new Set(p.ds.fields.map((f) => f.id)),
    ids = new Set(p.measures.map((m) => m.id));
  if (
    !axes.length ||
    axes.length + p.measures.length > 10 ||
    new Set(axes).size !== axes.length ||
    fields.size !== p.ds.fields.length ||
    ids.size !== p.measures.length ||
    (p.rank && !ids.has(p.rank)) ||
    [
      ...axes,
      ...p.ds.grain,
      ...p.ds.filters.map((f) => f.field),
      ...p.ds.orderBy.map((f) => f.field),
    ].some((f) => !fields.has(f))
  )
    throw Error('AXES');
  const doc = { ...blank(p.title, p.ds), measures: p.measures };
  for (const m of p.measures) {
    if (
      m.dataset !== p.ds.id ||
      (m.kind === 'aggregate' && !fields.has(m.field)) ||
      (m.kind === 'derived' &&
        !validFormula(m.expr, { ...doc, measures: operands(doc, p.ds.id, m.id) }, p.ds))
    )
      throw Error('METRIC');
  }
  return p;
}
// All execution paths rank after aggregation, retaining population totals.
export function execution(p: Plan) {
  return block(plan(p), true);
}
function ordering(p: Plan): BlockReport['analysisOrder'] {
  if (!p.top && p.sort === 'source') return;
  return {
    axes: dimensions(p),
    measure: p.rank ?? p.measures[0].id,
    direction: p.sort === 'asc' ? 'asc' : 'desc',
    top: p.top,
  };
}

export function block(p: Plan, report = false): BlockReport {
  const order = report && ordering(p);
  const base = {
    id: 'analysis',
    dataset: p.ds.id,
    measures: p.measures.map((m) => m.id),
    grandTotal: true,
    repeatHeader: true,
  };
  return {
    ...blank(p.title, p.ds),
    ...(order ? { analysisOrder: order } : {}),
    measures: p.measures,
    layout: {
      kind: 'block',
      blocks: [
        !order && p.rows.length && p.columns.length
          ? {
              ...base,
              kind: 'crossTab',
              rows: p.rows,
              columns: p.columns,
              rowTotals: true,
              columnTotals: true,
            }
          : {
              ...base,
              kind: 'groupedTable',
              groups: dimensions(p).map((field) => ({ field, subtotal: !order })),
            },
      ],
    },
  };
}
export function grid(p: Plan) {
  const doc = blank(p.title, p.ds),
    layout = doc.layout;
  const order = ordering(p);
  if (order) doc.analysisOrder = order;
  doc.measures = p.measures;
  layout.repeatHeaderRows = 1;
  let parent: string | undefined;
  const axes = dimensions(p);
  for (const [c, id] of [...axes, ...p.measures.map((m) => m.id)].entries()) {
    const measure = p.measures[c - axes.length];
    const label = measure?.label ?? p.ds.fields.find((f) => f.id === id)!.label;
    write(layout, { r: 0, c }, { kind: 'text', text: label }).style = 'header';
    const cell = write(
      layout,
      { r: 1, c },
      measure
        ? { kind: 'measure', measure: id }
        : { kind: 'dimension', field: id, expand: 'down', order: 'source' },
    );
    if (parent) cell.scope.left = { mode: 'explicit', cell: parent };
    if (!measure) parent = cell.id;
    else cell.format = measure.format;
  }
  // Totals use unscoped measures, including for non-additive metrics and Top N.
  const title = write(layout, { r: 2, c: 0 }, { kind: 'text', text: '筛选后总计' });
  title.style = 'total';
  title.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
  p.measures.forEach((measure, i) => {
    const cell = write(
      layout,
      { r: 2, c: axes.length + i },
      { kind: 'measure', measure: measure.id },
    );
    cell.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
    cell.style = 'total';
    cell.format = measure.format;
  });
  return doc;
}
export function drill(p: Plan, g: Group): Plan {
  const axes = dimensions(p);
  if (g.key.length !== axes.length || g.key.includes(null)) throw Error('EMPTY_KEY');
  const filters = [
    ...p.ds.filters,
    ...axes.map(
      (field, i) =>
        ({
          field,
          operator: 'eq',
          missing: 'reject',
          value: { kind: 'literal', value: g.key[i]! },
        }) as const,
    ),
  ];
  return {
    ...p,
    ds: { ...p.ds, filters },
    rows: p.ds.grain,
    columns: [],
    top: 0,
    sort: 'source',
    view: 'table',
  };
}
export type DisplayPlan = Pick<Plan, 'top' | 'sort' | 'rank' | 'view' | 'rows' | 'columns'> & {
  ds: { fields: { id: string; label: string }[] };
  measures: { id: string; label: string; format: { kind: string; scale?: number } }[];
};
export function ranked(p: DisplayPlan, groups: Group[]) {
  const id = p.rank ?? p.measures[0].id;
  if (!p.top && p.sort === 'source') return groups;
  return [...groups]
    .sort((a, b) => {
      const x = a.values[id],
        y = b.values[id];
      return x == null ? Number(y != null) : y == null ? -1 : p.sort === 'asc' ? x - y : y - x;
    })
    .slice(0, p.top || groups.length);
}
export function pivot(groups: Group[], offset: number) {
  const rows = new Map<string, Group['key']>(),
    cols = new Map<string, Group['key']>(),
    cells = new Map<string, Map<string, Group>>();
  for (const g of groups) {
    const a = g.key.slice(0, offset),
      b = g.key.slice(offset),
      r = JSON.stringify(a),
      c = JSON.stringify(b);
    rows.set(r, a);
    cols.set(c, b);
    if (!cells.has(r)) cells.set(r, new Map());
    cells.get(r)!.set(c, g);
  }
  return { rows: [...rows], cols: [...cols], cells };
}
