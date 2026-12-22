import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { Difference, VerifyRepair } from './RepairResults';
import { blank } from './grid/commands';

const request = vi.hoisted(() => vi.fn());
vi.mock('../services/reportDesignerService', () => ({ request }));
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const doc = blank('Review', {
  id: 'data',
  source: { kind: 'model', modelCode: 'orders' },
  fields: [{ id: 'amount', label: 'Amount', type: 'decimal', nullable: true }],
  grain: ['amount'],
  filters: [],
  orderBy: [],
});
const data = {
  proof: 'a',
  checked: 2,
  rows: [
    {
      kind: 'total',
      label: 'Sales',
      row: 0,
      column: 0,
      before: '0',
      after: '9007199254740993.01',
      delta: '9007199254740993.01',
    },
  ],
};
const props = {
  doc,
  next: doc,
  code: 'Trial',
  context: { params: '{"year":2026}', revision: 4, pid: 'abc' },
};

it('keeps decimal strings exact and displays the selected history side', () => {
  const view = render(<Difference data={data} side="before" />);
  expect(screen.getByText('0')).toBeTruthy();
  expect(screen.queryByText(data.rows[0].after)).toBeNull();
  view.rerender(<Difference data={data} side="after" />);
  expect(screen.getByText(data.rows[0].after)).toBeTruthy();
});
it('never submits invalid parameters', () => {
  render(<VerifyRepair {...props} context={{}} apply={vi.fn()} />);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});
it.each([403, 409, 422])('keeps the draft when confirmation fails with %i', async (status) => {
  const apply = vi.fn();
  request.mockResolvedValueOnce(data).mockRejectedValueOnce({ status });
  render(<VerifyRepair {...props} apply={apply} />);
  fireEvent.click(await screen.findByTestId('repair-confirm'));
  await screen.findByRole('alert');
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    ...JSON.parse(request.mock.calls[0][1].body),
    expected: 'a',
  });
  expect(apply).not.toHaveBeenCalled();
  expect(screen.queryByTestId('repair-confirm')).toBeNull();
});
it('discards a late confirmation on unmount even if the transport ignores abort', async () => {
  let finish!: (v: typeof data) => void;
  const apply = vi.fn();
  request.mockResolvedValueOnce(data).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<VerifyRepair {...props} apply={apply} />);
  fireEvent.click(await screen.findByTestId('repair-confirm'));
  view.unmount();
  await act(async () => finish(data));
  expect(apply).not.toHaveBeenCalled();
});
