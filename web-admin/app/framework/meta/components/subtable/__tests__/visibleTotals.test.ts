import { expect, it } from 'vitest';
import { computeVisibleTotals } from '../SubTableSummaryRow';

it('uses the visible sum once even when another aggregate precedes it', () => {
  const rows = [{ amount: 10, hidden: 2 }, { amount: 20, hidden: 4 }];
  expect(computeVisibleTotals(rows, {
    fields: [
      { field: 'amount', aggregation: 'avg' },
      { field: 'hidden', aggregation: 'sum' },
      { field: 'amount', aggregation: 'sum' },
      { field: 'amount', aggregation: 'sum' },
    ],
  }, [{ field: 'amount' }])).toEqual([{ field: 'amount', value: 30 }]);
  expect(computeVisibleTotals(rows, undefined, [])).toEqual([]);
});
