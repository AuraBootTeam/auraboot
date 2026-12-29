import { expect, it } from 'vitest';
import { rankSummary } from '../../../screen/RankReview';
import type { DisplayPlan, Result } from '../exploration';
import { csvDetails } from '~/plugins/core-designer/components/report-designer/contract/grid/ScopedExport';
const plan: DisplayPlan = {
  ds: { fields: [] },
  rows: ['dept'],
  columns: [],
  view: 'table',
  measures: [{ id: 'sales', label: 'Sales', format: { kind: 'number' } }],
  sort: 'desc',
  top: 1,
};
const data: Result = {
  groups: [0.1, 0.2].map((sales, i) => ({ key: [i], values: { sales } })),
  totals: { sales: 0.3 },
};
it('keeps the published total independent from Top N and sort direction', () => {
  expect(rankSummary(plan, data, true)).toMatchObject({ total: 0.3, inside: 0.2, other: 0.1 });
  expect(rankSummary({ ...plan, sort: 'asc' }, data, true)).toMatchObject({
    total: 0.3,
    inside: 0.1,
    other: 0.2,
  });
  expect(data.groups[0].values.sales).toBe(0.1);
});
it('does not infer a residual from incomplete, null or nonadditive projections', () => {
  expect(rankSummary(plan, data, false)).toBeUndefined();
  expect(rankSummary(plan, { ...data, totals: { sales: 5 } }, true)).toBeUndefined();
  expect(
    rankSummary(plan, { ...data, groups: [{ key: [], values: { sales: null } }] }, true),
  ).toBeUndefined();
});
it('quotes cells, neutralizes spreadsheet commands and keeps negative decimals numeric', () => {
  expect(
    csvDetails({
      columns: ['=header', 'money', 'text'],
      count: 1,
      rows: [['\t+2', '-9.02', 'a,"b"']],
    }),
  ).toBe('\ufeff"\'=header","money","text"\r\n"\'\t+2","-9.02","a,""b"""');
});
it('refuses truncated exports', () => {
  expect(() => csvDetails({ columns: ['a'], count: 26, rows: [['b']] })).toThrow();
  expect(() => csvDetails({ columns: ['a'], count: 1, rows: [[]] })).toThrow();
});
