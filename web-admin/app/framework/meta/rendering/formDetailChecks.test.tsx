import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { DetailChecks, useDetailCheck } from './formDetailChecks';
import { useSubTableValidation } from './blocks/subtable/useSubTableValidation';

function Lines({ limit }: { limit: number }) {
  const { validateCrossRowRules } = useSubTableValidation({
    t: (k: string) => k,
    locale: 'en-US',
    parentRecordData: { limit },
    config: {
      childModel: 'line',
      parentField: 'parent',
      columns: [],
      crossRowRules: [
        {
          id: 'limit',
          field: 'amount',
          aggregation: 'sum',
          operator: 'lte',
          value: '$' + '{record.limit}',
          message: { 'zh-CN': '超限', 'en-US': 'Over limit' },
        },
      ],
    },
  });
  useDetailCheck(() => validateCrossRowRules([{ amount: 80 }, { amount: 40 }]));
  return null;
}

it('uses the latest parent limit even if no line changed and unregisters on unmount', () => {
  const checks = new Set<() => string[]>();
  const tree = (limit: number) => (
    <DetailChecks.Provider value={checks}>
      <Lines limit={limit} />
    </DetailChecks.Provider>
  );
  const { rerender, unmount } = render(tree(128));
  const errors = () => Array.from(checks).flatMap((check) => check());
  expect(errors()).toEqual([]);
  rerender(tree(110));
  expect(errors()).toEqual(['Over limit']);
  rerender(tree(120));
  expect(errors()).toEqual([]);
  unmount();
  expect(checks.size).toBe(0);
});
