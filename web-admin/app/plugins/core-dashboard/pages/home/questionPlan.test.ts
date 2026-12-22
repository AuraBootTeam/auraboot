import { describe, it, expect } from 'vitest';
import { period, decode, corrected } from './questionPlan';
import { start, block, grid } from './exploration';
const today = new Date(2026, 0, 20);
const draft = start('测试', {
  id: 'orders',
  source: { kind: 'shared', code: 'sales', version: 7 },
  fields: [
    { id: 'region', label: '区域', type: 'string', nullable: false },
    { id: 'amount', label: '金额', type: 'decimal', nullable: true },
    { id: 'month', label: '月份', type: 'string', nullable: false },
  ],
  filters: [
    {
      field: 'region',
      operator: 'ne',
      missing: 'reject',
      value: { kind: 'literal', value: 'West' },
    },
  ],
  orderBy: [],
  grain: ['region', 'month'],
});

describe('grounded period and scope review', () => {
  it.each([
    ['今年三月各区域的订单数', '2026-03-01', '2026-04-01'],
    ['上个月', '2025-12-01', '2026-01-01'],
    ['去年十二月', '2025-12-01', '2026-01-01'],
    ['上季度', '2025-10-01', '2026-01-01'],
    ['2024年第二季度', '2024-04-01', '2024-07-01'],
    ['2025年12月至2026年2月', '2025-12-01', '2026-03-01'],
    ['2024-02-29', '2024-02-29', '2024-03-01'],
    ['去年', '2025-01-01', '2026-01-01'],
    ['昨天', '2026-01-19', '2026-01-20'],
  ])('normalizes %s', (s, from, until) => expect(period(s, today)).toEqual({ from, until }));
  it.each(['每月', '各月份', '逐月'])('does not default a grouping to this month: %s', (q) =>
    expect(period(q, today)).toBeUndefined(),
  );
  it.each([
    '今年十三月',
    '2025-02-29',
    '一月和三月',
    '去年同比',
    '最近三个月',
    '上半年',
    '二月到一月',
  ])('requires clarification for %s', (q) => expect(() => period(q, today)).toThrow());
  it('catches an omitted date and retains every non-time restriction on correction', () => {
    const { selected, clarify } = decode(
      draft,
      '今年三月按区域统计订单数',
      '区域 count * all',
      today,
    );
    expect(clarify).toBe(true);
    const next = corrected(draft, { ...selected, op: 'sum', field: 'amount' });
    expect(next.ds.filters).toEqual([
      ...draft.ds.filters,
      {
        field: 'month',
        operator: 'ge',
        value: { kind: 'literal', value: '2026-03' },
        missing: 'reject',
      },
      {
        field: 'month',
        operator: 'lt',
        value: { kind: 'literal', value: '2026-04' },
        missing: 'reject',
      },
    ]);
    expect(draft.ds.filters).toHaveLength(1);
    const feb = decode(next, '二月区域金额', '区域 sum 金额 period', today).selected;
    const updated = corrected(next, feb, next.ds.filters.slice(-2));
    expect(updated.ds.filters).toHaveLength(3);
    expect(updated.ds.filters[0]).toEqual(draft.ds.filters[0]);
    expect(updated.ds.filters[1].value).toEqual({ kind: 'literal', value: '2026-02' });
    expect(block(next).datasets).toEqual(grid(next).datasets);
    expect(grid(next).datasets[0].source).toEqual(draft.ds.source);
    expect(() => corrected(draft, { ...selected, from: '2026-03-31' })).toThrow();
  });
  it('separates periodic grouping from restrictions and rejects guessed metrics', () => {
    const { selected, clarify } = decode(draft, '逐月汇总金额', '区域 sum 金额 period', today);
    expect(clarify).toBe(false);
    expect(selected.axis).toBe('month');
    expect(corrected(draft, selected).ds.filters).toEqual(draft.ds.filters);
    expect(() => decode(draft, '分区域看看业务表现', '区域 sum 金额 all')).toThrow('CLARIFY');
    expect(decode(draft, '每月金额', '月份 sum 金额 all', today).selected.from).toBe('');
  });
  it('rejects missing and colliding display labels before executing a query', () => {
    const copy = structuredClone(draft);
    copy.ds.fields.push({ ...copy.ds.fields[1], id: 'other' });
    for (const a of ['区域 sum 金额 all', '区域 sum 未知 all'])
      expect(() => decode(copy, '合计', a)).toThrow('CLARIFY');
    expect(() => decode(copy, '无权读取', '区域 count * all')).toThrow('DENY');
    expect(() => decode(copy, '查询', 'script')).toThrow('QUESTION_RETRY');
  });
});
