import { readFileSync } from 'node:fs';
import { propose, reopen, samePreview } from './ReportDrafts';
import { describe, it, expect } from 'vitest';
import {
  start,
  fieldMeasure,
  starterPairs,
  quickStart,
  plan,
  block,
  grid,
  drill,
  pivot,
  ranked,
  type Group,
  type Plan,
} from './exploration';
import { validateGrid } from '~/plugins/core-designer/components/report-designer/contract/grid/commands';
function example(): Plan {
  const p = start('Analysis', {
    id: 'orders',
    source: { kind: 'shared', code: 'sales', version: 3 },
    fields: ['region', 'status', 'amount'].map((id) => ({
      id,
      label: id,
      type: id === 'amount' ? 'decimal' : 'string',
      nullable: false,
    })),
    grain: ['amount'],
    filters: [],
    orderBy: [],
  });
  p.rows = ['region'];
  p.columns = ['status'];
  p.measures = [
    {
      kind: 'aggregate',
      dataset: 'orders',
      id: 'sales',
      label: 'Amount',
      format: { kind: 'number' },
      field: 'amount',
      op: 'sum',
    },
  ];
  return p;
}
const groups: Group[] = [
  { key: ['east', 'sent'], values: { sales: 15 } },
  { key: ['west', 'new'], values: { sales: null } },
  { key: ['east', 'new'], values: { sales: 30 } },
];
describe('Exploration', () => {
  it('keeps source revision and metric bindings through both conversions', () => {
    const p = plan(example());
    expect(block(p).layout.blocks[0]).toMatchObject({
      kind: 'crossTab',
      rows: ['region'],
      columns: ['status'],
      measures: ['sales'],
    });
    const doc = grid(p);
    validateGrid(doc.layout);
    expect(doc.datasets[0].source).toEqual({ kind: 'shared', code: 'sales', version: 3 });
    const cells = doc.layout.cells.filter((c) => c.row === 'r2');
    expect(
      doc.layout.cells.find((c) => c.row === 'r3' && c.content.kind === 'measure'),
    ).toMatchObject({
      scope: { left: { mode: 'none' }, top: { mode: 'none' } },
      content: { measure: 'sales' },
    });
    expect(cells.slice(1).map((c) => c.scope.left)).toEqual(
      cells.slice(0, 2).map((c) => ({ mode: 'explicit', cell: c.id })),
    );
    expect(block({ ...p, rows: [] }).layout.blocks[0]).toMatchObject({
      kind: 'groupedTable',
      groups: [{ field: 'status' }],
    });
  });
  it('round trips only configuration and rejects foreign sources, orphan fields and cycles', () => {
    const p = example();
    expect(plan({ ...p, groups })).toEqual(p);
    expect(() => plan({ ...p, ds: { ...p.ds, source: { kind: 'sql' } } })).toThrow();
    expect(() => plan({ ...p, rows: ['unknown'] })).toThrow();
    expect(() => plan({ ...p, columns: p.rows })).toThrow();
    expect(() =>
      plan({
        ...p,
        measures: [
          { ...p.measures[0], kind: 'derived', expr: { kind: 'measure', measure: 'sales' } },
        ],
      }),
    ).toThrow();
  });
  it('ranks tuples without mutating input and keeps missing cells distinct from null', () => {
    const p = example();
    expect(ranked({ ...p, top: 1 }, groups)).toEqual([groups[2]]);
    expect(ranked({ ...p, sort: 'asc' }, groups)).toEqual([groups[0], groups[2], groups[1]]);
    const { rows, cols, cells } = pivot(groups, 1);
    expect(rows).toHaveLength(2);
    expect(cols).toHaveLength(2);
    expect(cells.get(rows[1][0])?.has(cols[0][0])).toBe(false);
    expect(cells.get(rows[1][0])?.get(cols[1][0])?.values.sales).toBeNull();
  });
  it('keeps typed drill keys and existing filters, never broadens null drill', () => {
    const p = example();
    p.ds.filters = [
      { field: 'amount', operator: 'gt', missing: 'reject', value: { kind: 'literal', value: 0 } },
    ];
    const detail = drill(p, groups[0]);
    expect(detail.ds.filters.map((f) => f.value)).toEqual(
      [0, 'east', 'sent'].map((value) => ({ kind: 'literal', value })),
    );
    expect(detail.rows).toEqual(p.ds.grain);
    expect(p.ds.filters).toHaveLength(1);
    expect(() => drill(p, { key: ['east', null], values: {} })).toThrow();
  });
});

it('ranks entire tuples by the selected measure without changing pivot axes or filters', () => {
  const p = example();
  p.measures.push({
    kind: 'countRows',
    dataset: 'orders',
    id: 'count',
    label: 'Orders',
    format: { kind: 'number' },
  });
  p.rank = 'count';
  p.top = 4;
  const expected = { axes: ['region', 'status'], measure: 'count', direction: 'desc', top: 4 };
  expect(block(p, true).analysisOrder).toEqual(expected);
  expect(grid(p).analysisOrder).toEqual(expected);
  expect(block(p, true).layout.blocks[0].kind).toBe('groupedTable');
  expect(block(p).layout.blocks[0].kind).toBe('crossTab');
  expect(grid(drill(p, groups[0])).analysisOrder).toBeUndefined();
});

it('restores the private plan and rejects stale rows despite equal totals', () => {
  const p = plan(example());
  for (const mode of ['grid', 'block'] as const) {
    const proposal = propose(p, mode);
    expect(propose(reopen(proposal), mode)).toEqual(proposal);
  }
  const result = { groups, totals: { sales: 45 } };
  const before = {
    rows: groups.map(({ key, values }) => ({
      key,
      values: { sales: values.sales === null ? null : String(values.sales) },
    })),
    totals: { sales: '45' },
  };
  expect(samePreview(p, result, before)).toBe(true);
  before.rows[1].values.sales = '0';
  expect(samePreview(p, result, before)).toBe(false);
});

const contract = JSON.parse(
  readFileSync('../platform/src/test/resources/report/v2.1/analysis-contract.json', 'utf8'),
);
it('shares draft, Block, grid and display semantics with the server', () => {
  const population: Group[] = contract.values.map((sales: number | null, i: number) => ({
    key: [i, 'open'],
    values: { sales },
  }));
  for (const row of contract.ranking) {
    const p = { ...example(), sort: row.sort, top: row.top };
    if (row.invalid) {
      expect(() => plan(p)).toThrow();
      continue;
    }
    expect(propose(p, 'grid').source.analysisOrder ?? null).toEqual(row.order);
    expect(block(p, true).analysisOrder ?? null).toEqual(row.order);
    expect(grid(p).analysisOrder ?? null).toEqual(row.order);
    expect(ranked(p, population).map((g) => g.key[0])).toEqual(row.indices);
    expect(population.map((g) => g.values.sales)).toEqual(contract.values);
  }
});

it('round trips named groups, sets and remainder through both report modes', () => {
  const v = plan({
    ...example(),
    top: 1,
    remainder: 'Other',
    buckets: [{ field: 'region', members: ['east', 'west'], label: 'Coast' }],
  });
  for (const mode of ['block', 'grid'] as const) {
    const copy = reopen(propose(v, mode));
    expect(copy.buckets).toEqual(v.buckets);
    expect(copy.remainder).toBe('Other');
    expect(grid(copy).analysisBuckets).toEqual(block(v, true).analysisBuckets);
  }
  const tail = { key: ['Other', 'Other'], values: { sales: 99 } };
  expect(ranked(v, [tail, ...groups])).toEqual([groups[2], tail]);
  expect(() => drill(v, tail)).toThrow();
});
it('intersects a drilled group with the active membership set and advances one level', () => {
  const v = plan({
    ...example(),
    columns: [],
    levels: ['status'],
    buckets: [
      { field: 'region', members: ['east', 'west'], label: 'Coast' },
      { field: 'region', members: ['east'] },
    ],
  });
  const detail = drill(v, { key: ['Coast'], values: { sales: 45 } });
  expect(detail.rows).toEqual(['status']);
  expect(detail.buckets).toEqual([{ field: 'region', members: ['east'] }]);
  expect(() => plan({ ...v, buckets: [...v.buckets!, v.buckets![0]] })).toThrow();
});

it('reopens both draft layouts after a server round trip with no drill path', () => {
  for (const mode of ['block', 'grid'] as const) {
    const proposal = propose(example(), mode);
    const wire = JSON.parse(JSON.stringify({ ...proposal, levels: null }));
    expect(propose(reopen(wire), mode)).toEqual(proposal);
  }
});

it('builds a reversible starter from the same field mapping and pinned dataset', () => {
  const p = start('Orders', example().ds);
  const [{ axis, metric }] = starterPairs(p);
  const next = plan({ ...p, rows: [axis.id], measures: [fieldMeasure(p.ds, metric, 'sales')] });
  expect(next.measures[0]).toMatchObject({ field: 'amount', op: 'sum', dataset: 'orders' });
  expect(next.ds.source).toEqual(p.ds.source);
  expect(next.rows).toEqual(['region']);
  expect(starterPairs(next)).toEqual([]);
  expect(p.measures).toEqual([]);
  expect(fieldMeasure(p.ds, axis, 'count')).toMatchObject({ op: 'count' });
});

it('previews the first suggested grouping without changing source filters or existing plans', () => {
  const p = start('Orders', example().ds);
  const q = quickStart(p, 'auto');
  expect(q.rows).toEqual(['region']);
  expect(q.measures[0]).toMatchObject({ id: 'auto', field: 'amount', op: 'sum' });
  expect(q.ds).toEqual(p.ds);
  expect(p.rows).toEqual([]);
  expect(quickStart(q, 'new')).toBe(q);
  const empty = { ...p, ds: { ...p.ds, fields: [] } };
  expect(quickStart(empty, 'new')).toBe(empty);
});
