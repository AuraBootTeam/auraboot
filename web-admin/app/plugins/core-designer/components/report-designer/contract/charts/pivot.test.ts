import { describe, it, expect } from 'vitest';
import { compare, type View, defaults, accepts, pivot, place, restrict, ops } from './pivot';
import type { Chart } from './model';
const chart: Chart = {
  spec: {
    id: 'orders',
    dataset: 'main',
    group: 'a',
    title: 'orders',
    color: '#112233',
    levels: ['area', 'team', 'client'],
    mark: 'bar',
    field: 'amount',
    aggregate: 'avg',
  },
  labels: ['area', 'team', 'client'],
  leaves: [
    { path: ['East', 'Web', 'A'], value: '9', count: 3 },
    { path: ['East', 'Shop', 'B'], value: '3', count: 1 },
    { path: ['West', 'Shop', 'B'], value: '6', count: 2 },
    { path: [null, 'Shop', 'C'], value: null, count: 0 },
    { path: ['', 'Shop', 'C'], value: '12', count: 1 },
  ],
};
describe('personal pivot', () => {
  it('distinguishes null, empty and absent cells and recomputes weights across totals', () => {
    const v = defaults(chart),
      p = pivot(chart, v);
    expect(p.rows.length).toBe(4);
    expect(p.value()).toBe('4.285714285714');
    expect(p.value('["East"]')).toBe('3');
    expect(p.value('["West"]', '["Web"]')).toBeNull();
    expect(p.value('[null]')).toBeNull();
    expect(p.value('[""]')).toBe('12');
    expect(
      pivot(chart, { ...v, rows: v.columns, columns: v.rows }).value('["Web"]', '["East"]'),
    ).toBe('3');
  });
  it('moves dimensions without duplication, filters exact keys and rejects forged dimensions', () => {
    const v = place(restrict(defaults(chart), [0], ['East']), 2, 'rows');
    expect(pivot(chart, { ...v, op: 'sum' }).value()).toBe('12');
    expect(pivot(chart, { ...v, op: 'count' }).value()).toBe('4');
    expect(place(v, 1, 'rows').columns).toEqual([]);
    expect(accepts(chart, { ...v, columns: [2] })).toBe(false);
    expect(accepts(chart, { ...v, columns: [3] })).toBe(false);
    expect(ops({ ...chart, spec: { ...chart.spec, aggregate: 'max' } })).toEqual(['max', 'count']);
  });
});

describe('comparison measures', () => {
  const units: Chart = {
    ...chart,
    spec: {
      ...chart.spec,
      id: 'units',
      field: 'qty',
      levels: ['team', 'area', 'client', 'batch'],
      aggregate: 'sum',
    },
    leaves: [
      { path: ['Web', 'East', 'A', '1'], count: 1, value: '1' },
      { path: ['Web', 'East', 'A', '2'], count: 1, value: '2' },
      { path: ['Shop', 'East', 'B', '3'], count: 1, value: '1' },
      { path: ['Shop', 'West', 'B', '4'], count: 1, value: '0' },
      { path: ['Shop', null, 'C', '5'], count: 0, value: null },
      { path: ['Shop', '', 'C', '6'], count: 1, value: '2' },
    ],
  };
  const v: View = {
    ...defaults(chart),
    op: 'sum',
    comparisons: [
      { kind: 'measure', source: 'units', op: 'sum' },
      { kind: 'ratio', source: 'units', op: 'sum' },
      { kind: 'distinct', dim: 2 },
      { kind: 'distinct', dim: 0 },
    ],
  };
  it('aligns by field, folds extra levels and divides independent subtotals', () => {
    const [qty, price, clients, areas] = compare([chart, units], v).metrics;
    expect(qty('["East"]', '["Web"]')).toBe('3');
    expect(price('["East"]')).toBe('3');
    expect(price('["West"]')).toBeNull();
    expect(price('[null]')).toBeNull();
    expect(price()).toBe('5');
    expect(clients()).toBe('3');
    expect(areas()).toBe('3');
    expect(clients('', '["Shop"]')).toBe('2');
    expect(clients('["West"]', '["Web"]')).toBeNull();
    const scoped = compare([chart, units], restrict(v, [0], ['East']));
    expect(scoped.metrics.map((read) => read())).toEqual(['4', '3', '2', '1']);
  });
  it('does not divide rounded average strings', () => {
    const small = {
      ...chart,
      leaves: [{ path: ['East', 'Web', 'A'], count: 2, value: '0.0000000000002' }],
    };
    const peer = {
      ...units,
      leaves: [{ path: ['Web', 'East', 'A', '1'], count: 2, value: '0.0000000000001' }],
    };
    const result = compare([small, peer], {
      ...defaults(small),
      comparisons: [{ kind: 'ratio', source: 'units', op: 'avg' }],
    });
    expect(result.metrics[0]()).toBe('2');
  });
  it('rejects stale and forged view references before using any values', () => {
    expect(accepts(chart, v, [chart])).toBe(false);
    for (const change of [
      { dataset: 'other' },
      { levels: ['area', 'client'] },
      { levels: ['client', 'area', 'team', 'team'] },
      { aggregate: 'min' as const },
    ]) {
      expect(() => compare([chart, { ...units, spec: { ...units.spec, ...change } }], v)).toThrow(
        'INVALID_VIEW',
      );
    }
    for (const comparisons of [
      [{ kind: 'distinct', dim: -1 }],
      [{ kind: 'ratio', source: 'missing', op: 'sum' }],
      [
        { kind: 'distinct', dim: 0 },
        { kind: 'distinct', dim: 0 },
      ],
      [null],
      Array(8).fill({ kind: 'distinct', dim: 1 }),
    ]) {
      expect(accepts(chart, { ...v, comparisons } as View, [chart, units])).toBe(false);
    }
  });
});

describe('explicit cross-dataset pivot keys', () => {
  const main: Chart = {
    ...chart,
    pivotKeys: [0, 1],
    spec: { ...chart.spec, id: 'sales', levels: ['region', 'seller'], aggregate: 'sum' },
    leaves: [
      { path: ['East', 'A'], value: '325', count: 3 },
      { path: ['East', 'B'], value: '198', count: 2 },
      { path: ['West', 'A'], value: '285', count: 1 },
    ],
  };
  const other: Chart = {
    ...chart,
    pivotKeys: [1, 0],
    spec: {
      ...chart.spec,
      id: 'paid',
      dataset: 'receipts',
      levels: ['sellerCode', 'regionCode', 'receipt'],
      aggregate: 'sum',
    },
    leaves: [
      { path: ['A', 'East', '1'], value: '100', count: 1 },
      { path: ['A', 'East', '2'], value: '150', count: 1 },
      { path: ['A', 'West', '3'], value: '0', count: 1 },
      { path: ['C', 'East', '4'], value: '75', count: 1 },
    ],
  };
  const view: View = {
    ...defaults(main),
    comparisons: [
      { kind: 'measure', source: 'paid', op: 'sum' },
      { kind: 'ratio', source: 'paid', op: 'sum' },
    ],
  };
  it('excludes orphan tuples before aggregating and preserves zero vs missing', () => {
    const result = compare([main, other], view);
    expect(result.coverage.get('paid')).toEqual({ total: 3, missing: 1, excluded: 1 });
    expect(result.value()).toBe('808');
    expect(result.metrics[0]()).toBe('250');
    expect(result.metrics[1]()).toBe('3.232');
    expect(result.metrics[0]('["East"]', '["B"]')).toBeNull();
    expect(result.metrics[0]('["West"]', '["A"]')).toBe('0');
    expect(result.metrics[1]('["West"]', '["A"]')).toBeNull();
    const west = compare([main, other], restrict(view, [0], ['West']));
    expect(west.coverage.get('paid')).toEqual({ total: 1, missing: 0, excluded: 0 });
    expect(west.metrics[0]()).toBe('0');
  });
  it('rejects unavailable or stale relation metadata, including on saved views', () => {
    for (const pivotKeys of [undefined, [], [0], [0, 0], [0, -1], [0, 3], [1.5, 0]]) {
      expect(accepts(main, view, [main, { ...other, pivotKeys }])).toBe(false);
    }
    const reverse: View = {
      ...defaults(other),
      comparisons: [{ kind: 'measure', source: 'sales', op: 'sum' }],
    };
    expect(accepts(other, reverse, [main, other])).toBe(true);
    expect(accepts(other, place(reverse, 2, 'rows'), [main, other])).toBe(false);
    expect(accepts(other, restrict(reverse, [2], ['1']), [main, other])).toBe(false);
  });
});
