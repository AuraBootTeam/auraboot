import { describe, it, expect } from 'vitest';
import { project, domain, arc, rect, intersects, type Chart, type Selection } from './model';
const chart: Chart = {
  spec: {
    id: 'orders',
    title: '订单',
    color: '#3165de',
    dataset: 'main',
    group: 'sales',
    levels: ['area', 'team'],
    mark: 'bar',
    aggregate: 'avg',
    field: 'amount',
  },
  labels: ['地区', '渠道'],
  leaves: [
    { path: ['East', 'Web'], value: '0.6', count: 3 },
    { path: ['East', 'Retail'], value: '0.4', count: 1 },
    { path: ['West', 'Web'], value: '-0.3', count: 1 },
    { path: [null, 'Retail'], value: null, count: 0 },
    { path: ['', 'Retail'], value: '0', count: 2 },
  ],
};
const from: Selection = { group: 'sales', source: 'other', keys: ['East', 'West'], prefix: [] };
describe('native chart projections', () => {
  it('uses counts for weighted averages and keeps null separate', () => {
    expect(project(chart, [])).toEqual([
      { key: 'East', value: '0.25' },
      { key: 'West', value: '-0.3' },
      { key: null, value: null },
      { key: '', value: '0' },
    ]);
  });
  it('selects multiple keys without filtering the source or a different group', () => {
    expect(project(chart, [], from)).toHaveLength(2);
    expect(project(chart, [], { ...from, source: 'orders' })).toHaveLength(4);
    expect(project(chart, [], { ...from, group: 'other' })).toHaveLength(4);
  });
  it('drills by entire prefix even with repeated child names', () => {
    expect(project(chart, ['East'], { ...from, prefix: ['East'], keys: ['Web'] })).toEqual([
      { key: 'Web', value: '0.2' },
    ]);
    expect(project(chart, ['East'], { ...from, prefix: ['West'], keys: ['Web'] })).toEqual([]);
  });
  it('merges decimal sums and extrema at each level', () => {
    for (const [aggregate, value] of [
      ['sum', '1'],
      ['max', '0.6'],
      ['min', '0.4'],
      ['count', '4'],
    ] as const) {
      expect(project({ ...chart, spec: { ...chart.spec, aggregate } }, [])[0].value).toBe(value);
    }
  });
  it('normalizes reverse brushes and respects edges', () => {
    const a = rect({ x: 12, y: 18 }, { x: 2, y: 6 });
    expect(a).toEqual({ x: 2, y: 6, w: 10, h: 12 });
    expect(intersects(a, { x: 12, y: 18, w: 1, h: 1 })).toBe(true);
    expect(intersects(a, { x: 13, y: 18, w: 1, h: 1 })).toBe(false);
  });
  it('scales signed axes independently', () => {
    const series = [
      { mark: 'bar', color: 'red', label: 'A', values: ['-25', '13'] },
      { mark: 'line', axis: 'right', color: 'blue', label: 'B', values: ['0', '0'] },
    ];
    expect(domain(series, 'left')).toEqual({ min: -25, max: 13 });
    expect(domain(series, 'right')).toEqual({ min: 0, max: 1 });
  });
  it('draws full rings without collapsing coincident endpoints', () => {
    const d = arc(0, 2 * Math.PI, 35, 60);
    expect(d.match(/ A /g)).toHaveLength(2);
    expect(d).not.toContain('NaN');
    expect(arc(0, Math.PI, 0, 60)).toContain('L 0 0');
  });
});
