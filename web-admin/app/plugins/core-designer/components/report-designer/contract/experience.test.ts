import { describe, it, expect } from 'vitest';
import { calendarPreview } from './grid/calendarPreview';
import { profile } from './SampleProfile';
import { scopeFilters } from './Continuity';
import { readView, summarize, chartConditions } from './charts/Insights';
import type { Chart } from './charts/model';

const chart: Chart = {
  spec: {
    id: 'sales',
    title: 'Sales',
    group: 'g',
    mark: 'bar',
    levels: ['region', 'store'],
    aggregate: 'sum',
    field: 'amount',
    dataset: 'orders',
    color: '#335599',
  },
  labels: ['Region', 'Store'],
  leaves: [
    { path: ['East', 'A'], count: 2, value: '500' },
    { path: ['North', 'B'], count: 1, value: '510' },
  ],
};
const selection = { source: 'sales', group: 'g', prefix: ['East'], keys: ['A'] };
const load = (selections: unknown[], scope = 'one') =>
  readView(JSON.stringify({ scope, selections }), 'one', [chart]);
describe('reader continuity', () => {
  it('keeps decimal contributions and weighted averages separate', () => {
    expect(summarize(chart)).toMatchObject({ total: '1010', share: '50.5%', records: 3 });
    expect(summarize(chart, selection)).toMatchObject({ total: '500', records: 2 });
    expect(
      summarize({ ...chart, spec: { ...chart.spec, aggregate: 'avg' } }, selection),
    ).toMatchObject({ total: '250', share: null });
    expect(
      summarize({
        ...chart,
        leaves: [...chart.leaves, { path: ['South', 'C'], count: 1, value: '-1' }],
      }).share,
    ).toBeNull();
  });
  it('restores only a valid hierarchy on the authorized board', () => {
    expect(load([selection])?.g).toEqual(selection);
    for (const bad of [
      { source: 'unknown' },
      { prefix: ['North'] },
      { keys: ['A', 'B'] },
      { keys: ['S'] },
      { pairs: [] },
      { keys: [1] },
      { prefix: 'East' },
    ])
      expect(load([{ ...selection, ...bad }])).toBeUndefined();
    expect(load([selection], 'two')).toBeUndefined();
    expect(load([selection, selection])).toBeUndefined();
    expect(readView('!', 'one', [chart])).toBeUndefined();
  });
  it('never flattens unrepresentable selections or drops unknown fields silently', () => {
    const ds = {
      fields: [
        { id: 'region', label: 'Region', type: 'string' as const, nullable: true },
        { id: 'day', label: 'Date', type: 'date' as const, nullable: true },
      ],
    };
    const conditions = chartConditions([chart], { g: selection });
    expect(scopeFilters(conditions, ds).missing).toEqual([1]);
    expect(
      scopeFilters(chartConditions([chart], { g: { ...selection, keys: ['A', 'B'] } }), ds, {
        1: 'region',
      }).missing,
    ).toEqual([1]);
    expect(
      scopeFilters(
        [{ id: 'month', label: 'Period', value: { start: '2026-04-01', end: '2026-04-30' } }],
        ds,
        { 0: 'day' },
      ).filters.map((f) => f.operator),
    ).toEqual(['ge', 'le']);
  });
  it('profiles blank text without losing false or zero', () =>
    expect(profile([null, ' ', false, 0, 0])).toEqual({ missing: 2, distinct: 2 }));
});
describe('delivery preview', () => {
  const now = new Date('2026-03-06T15:30:00Z');
  it('respects local day, override workdays and holidays', () => {
    expect(
      calendarPreview(now, 'Asia/Shanghai', '20:00', true, ['2026-03-09'], ['2026-03-07']),
    ).toEqual(['2026-03-07', '2026-03-10', '2026-03-11']);
    expect(calendarPreview(now, 'UTC', '20:00', true, [], [])?.[0]).toBe('2026-03-06');
  });
  it('rejects conflicting, invalid or missing inputs', () => {
    for (const day of ['2026-02-29', 'typo', '2026-03-07'])
      expect(calendarPreview(now, 'UTC', '10:15', true, [day], ['2026-03-07'])).toBeUndefined();
    expect(calendarPreview(now, 'Unknown', '10:15', true, [], [])).toBeUndefined();
    expect(calendarPreview(now, 'UTC', '24:01', true, [], [])).toBeUndefined();
  });
});

import { decodeScene } from './SharedScene';
import { completion, growth, trend } from './charts/periods';
import { testWatch } from './watchCells';
describe('shared report scope', () => {
  it('rejects locked, undeclared and stale query inputs', () => {
    const field = {
      id: 'region',
      label: 'Region',
      required: true,
      kind: 'text' as const,
      input: 'user' as const,
    };
    const view = JSON.stringify({ version: 1, scope: 'v1', params: { region: 'East' } });
    expect(decodeScene(view, 'v1', [field])?.params.region).toBe('East');
    expect(decodeScene(view, 'v1', [])).toBeUndefined();
    expect(decodeScene(view, 'v2', [field])).toBeUndefined();
    expect(decodeScene(view, 'v1', [{ ...field, readOnly: true }])).toBeUndefined();
    expect(decodeScene(view, 'v1', [{ ...field, input: 'route' }])).toBeUndefined();
  });
  it('preserves multi-select and matrix pairs without accepting a Cartesian expansion', () => {
    const many = { ...selection, prefix: [], keys: ['East', 'North'] };
    expect(load([many])?.g).toEqual(many);
    const matrix = { ...chart, spec: { ...chart.spec, mark: 'heatmap' as const } };
    const read = (pairs: string[][]) =>
      readView(JSON.stringify({ scope: 's', selections: [{ ...many, pairs }] }), 's', [matrix]);
    expect(
      read([
        ['East', 'A'],
        ['North', 'B'],
      ])?.g?.pairs,
    ).toHaveLength(2);
    expect(
      read([
        ['East', 'B'],
        ['North', 'A'],
      ]),
    ).toBeUndefined();
  });
  it('uses actual calendar peers, ignoring gaps and zero bases', () => {
    const leaves = ['2025-01', '2025-11', '2025-12', '2026-01'].map((day, i) => ({
      path: [day],
      value: String([80, 10, 100, 120][i]),
      count: 1,
    }));
    const data = { ...chart, labels: ['Month'], leaves };
    expect(trend(data)).toMatchObject({ prior: { rate: '+20.0%' }, year: { rate: '+50.0%' } });
    expect(trend({ ...data, leaves: leaves.filter((_, i) => i !== 2) })?.prior.rate).toBeNull();
    expect(growth('1', '0')).toBeNull();
    expect(completion('1010', '2020')).toBe('50.0%');
    expect(completion('1010', '-1')).toBeNull();
  });
  it('previews thresholds without rounding or inventing previous values', () => {
    expect(testWatch('GT', '10000000000000000000.01', '10000000000000000000')).toBe(true);
    expect(testWatch('LT', '42', '42')).toBe(false);
    expect(testWatch('PRESENT', '0')).toBe(true);
    expect(testWatch('RISE', '42')).toBeUndefined();
  });
});
