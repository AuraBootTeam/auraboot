import { expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { RankReview } from '../../../screen/RankReview';
import type { DisplayPlan } from '../exploration';

const p: DisplayPlan = {
  ds: { fields: [] },
  rows: ['dept'],
  columns: [],
  view: 'table',
  measures: [{ id: 'sales', label: 'Sales', format: { kind: 'number' } }],
  sort: 'desc',
  top: 1,
};
function view(values: number[], additive = true) {
  const toggle = vi.fn();
  const data = {
    groups: values.map((sales, i) => ({ key: ['Dept ' + i], values: { sales } })),
    totals: { sales: values.reduce((a, b) => a + b, 0) },
  };
  return {
    ...render(
      <RankReview p={p} data={data} additive={additive} all={false} toggle={toggle} focus>
        Pivot
      </RankReview>,
    ),
    toggle,
  };
}
it('pairs the ranked breakdown with the same shares and a route to all groups', () => {
  const v = view([183, 272]);
  expect(v.getByRole('table').textContent).toMatch(/272.*183.*455/);
  fireEvent.click(v.getByRole('button', { name: /显示占比|Show shares/ }));
  expect(v.getByTestId('native-plot').textContent).toContain('59.8%');
  fireEvent.click(v.getByRole('button', { name: /查看全部明细|View all details/ }));
  expect(v.toggle).toHaveBeenCalledOnce();
});
it('keeps signed totals but omits the percentage action', () => {
  const v = view([180, -20]);
  expect(v.getByRole('table').textContent).toContain('-20');
  expect(v.queryByRole('button', { name: /显示占比|Show shares/ })).toBeNull();
});
it('falls back to the original pivot for nonadditive data', () => {
  const v = view([25, 50], false);
  expect(v.getByText('Pivot')).toBeTruthy();
  expect(v.queryByTestId('native-plot')).toBeNull();
});
