import { fireEvent, render } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { DrillPath, documentHref } from './DrillPath';
vi.mock('./grid/GridSetup', () => ({ useLabel: () => (_zh: string, en: string) => en }));
vi.mock('~/contexts/AuthContext', () => ({ usePermission: () => false }));
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
it('navigates by depth even for duplicate labels and disables the active step', () => {
  const go = vi.fn();
  const view = render(
    <DrillPath root="All" steps={['West', 'West', 'Office']} current="Date" onGo={go} />,
  );
  for (const button of view.getAllByRole('button')) fireEvent.click(button);
  expect(go.mock.calls).toEqual([[0], [1], [2], [2]]);
  view.rerender(<DrillPath root="All" steps={[]} current="Zone" onGo={go} />);
  fireEvent.click(view.getByRole('button'));
  expect(go).toHaveBeenCalledTimes(4);
});
it('allows only local model records', () => {
  expect(documentHref('sales_order', 'pid-123')).toEqual('/p/sales_order/view/pid-123');
  for (const input of [null, {}, '', '../other', '//host', 'a?b', 'x%2f']) {
    expect(documentHref(input, 'record')).toBeUndefined();
    expect(documentHref('order', input)).toBeUndefined();
  }
});

it('keeps amounts with their own depth when returning to an ancestor', () => {
  const go = vi.fn();
  const v = render(
    <DrillPath
      root="All"
      steps={['East', 'Store']}
      amounts={['1010', '500', '325']}
      current="Date"
      onGo={go}
    />,
  );
  fireEvent.click(v.getByRole('button', { name: /East.*500/ }));
  expect(go).toHaveBeenCalledWith(1);
  expect(v.getByRole('button', { name: /Store.*325/ }).hasAttribute('disabled')).toBe(true);
});
