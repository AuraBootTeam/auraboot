import { expect, it } from 'vitest';
import { compareResults } from './trialComparison';
const a = {
  digest: 'a',
  sources: [],
  totals: { sales: 10 },
  groups: [
    { key: ['a'], values: { sales: 10 } },
    { key: ['b'], values: { sales: null } },
  ],
  instances: [{ id: 'A', row: ['a'], value: '10' }],
};
it('matches by coordinates and group, retaining null, additions and totals', () => {
  const b = { ...a, groups: [...a.groups].reverse() };
  expect(compareResults(a, b).every((x) => x.before === x.after)).toBe(true);
  expect(
    compareResults(a, { ...a, totals: { sales: 11 }, groups: [a.groups[0]], instances: [] })
      .filter((x) => x.before !== x.after)
      .map((x) => x.before),
  ).toEqual(['10', '∅', '10']);
  expect(() => compareResults(a, { ...b, instances: [...a.instances, ...a.instances] })).toThrow(
    'DUPLICATE',
  );
});
