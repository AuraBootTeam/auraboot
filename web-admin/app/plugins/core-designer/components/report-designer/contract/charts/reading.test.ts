import { expect, it } from 'vitest';
import { dates, readableMark, overview, memberColors, portions } from './reading';
import type { Chart } from './model';

function chart(mark: Chart['spec']['mark'], keys = ['East', 'West', 'Central']): Chart {
  return {
    spec: {
      id: mark,
      title: mark,
      mark,
      levels: ['region'],
      group: 'sales',
      aggregate: 'sum',
      field: 'amount',
      dataset: 'main',
      color: '#3155ef',
    },
    labels: ['Region'],
    leaves: keys.map((key) => ({ path: [key], value: '1', count: 1 })),
  };
}
const rows = [
  { key: 'East', value: '41' },
  { key: 'West', value: '42' },
  { key: 'Central', value: '400' },
];
it('summarizes only equivalent categorical charts, preserving independent links, dates and measures', () => {
  const duo = [chart('bar'), chart('donut')];
  expect(overview([...duo, chart('area')])).toBe(true);
  expect(overview([...duo, chart('line', ['2026-01'])])).toBe(false);
  for (const changes of [
    { field: 'orders' },
    { group: 'other' },
    { dataset: 'extra' },
    { aggregate: 'avg' as const },
    { levels: ['city'] },
    { goal: 0 },
  ]) {
    const c = chart('area');
    Object.assign(c.spec, changes);
    expect(overview([...duo, c])).toBe(false);
  }
});
it('uses calendar trends only for multiple real dates of the same grain', () => {
  const days = ['2024-02-29', '2024-03-01'].map((key) => ({ key, value: '1' }));
  expect(dates(days)).toBe(true);
  expect(dates([{ key: '2023-02-29', value: '1' }])).toBe(false);
  expect(dates([...days, { key: '2024-03', value: '1' }])).toBe(false);
  for (const mark of ['line', 'area'] as const) {
    expect(readableMark(chart(mark).spec, days)).toBe('line');
    expect(readableMark(chart(mark).spec, rows)).toBe('bar');
    expect(readableMark(chart(mark).spec, days.slice(0, 1))).toBe('bar');
  }
});
it('never invents shares from missing, negative, partial-page or nonadditive data', () => {
  const spec = chart('donut').spec;
  expect(portions(rows)).toEqual(['8.5%', '8.7%', '82.8%']);
  expect(readableMark(spec, rows)).toBe('donut');
  expect(readableMark({ ...spec, aggregate: 'avg' }, rows)).toBe('bar');
  for (const data of [
    [],
    rows.slice(0, 1),
    Array(10).fill(rows[0]),
    rows.map((r) => ({ ...r, value: '0' })),
    [...rows, { key: 'E', value: null }],
    [...rows, { key: 'W', value: '-1' }],
  ])
    expect(readableMark(spec, data)).toBe('bar');
});
it('retains category colors on reordering and selecting East alone', () => {
  const full = memberColors(chart('bar'), 0);
  const reordered = memberColors(chart('donut', ['Central', 'West', 'East']), 0);
  expect(full).toEqual(reordered);
  expect(new Set(full.values()).size).toBe(3);
  expect(memberColors(chart('bar', ['East']), 0).get('East')).toBe(full.get('East'));
});
