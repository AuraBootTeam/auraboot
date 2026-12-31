import { expect, it } from 'vitest';
import { loadRelatedPages, recordTotals } from '../recordTotals';
const amount = { fieldCode: 'v', label: '金额（元）', fieldType: 'decimal' };
it('requires known units and complete readable values', () => {
  expect(recordTotals([amount], [{ v: '0.1' }, { v: 0.2 }], 'zh-CN')[0].text).toBe('¥0.30');
  for (const v of [null, undefined, '***', '', NaN])
    expect(recordTotals([amount], [{ v }], 'en')).toEqual([]);
  expect(recordTotals([{ ...amount, label: '单价（元）' }], [{ v: 8 }], 'zh')).toEqual([]);
});
it('requires a complete unique set with matching parent', async () => {
  for (const [parent, pid, total, ok] of [
    ['a', '2', 2, true],
    ['b', '2', 2, false],
    ['a', '1', 2, false],
    ['a', '2', 3, false],
  ] as const) {
    const result = await loadRelatedPages(
      async (n) => ({
        records: [n === 1 ? { parent: 'a', pid: '1' } : { parent, pid }],
        total,
        hasNext: n === 1,
      }),
      'parent',
      'a',
      true,
    );
    expect(!!result.rows).toBe(ok);
  }
});
it('never reports partial amounts from on-demand or oversized results', async () => {
  for (const total of [undefined, 501]) {
    const page = await loadRelatedPages(
      async (n) => {
        expect(n).toBe(1);
        return { total, hasNext: true, records: [{ pid: 'A', parent: 'P' }] };
      },
      'parent',
      'P',
      true,
    );
    expect(page.rows).toBeUndefined();
  }
});

it('does not add averages, unit costs or cumulative measures', () => {
  for (const label of ['平均工时（小时）', '单位费用（元）', '累计金额（元）', 'Unit cost (CNY)'])
    expect(recordTotals([{ ...amount, label }], [{ v: 8 }], 'zh')).toEqual([]);
});
