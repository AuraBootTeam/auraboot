import { describe, it, expect } from 'vitest';
import { defaults, accepts, pivot, place, restrict, ops } from './pivot';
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
