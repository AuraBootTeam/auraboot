import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ReportBindings } from '../inspector/ReportBindings';
import { request } from '../../report-designer/services/reportDesignerService';
import { isBlockTypeAllowedForKind } from '../registry/kindPolicy';
import { createBlockTemplate } from '../registry/createBlockTemplate';

vi.mock('../../report-designer/services/reportDesignerService', () => ({ request: vi.fn() }));
it('limits report authoring to record surfaces', () => {
  for (const kind of ['form', 'detail', 'list', 'dashboard'] as const)
    expect(isBlockTypeAllowedForKind(kind, 'report-embed')).toBe(['form', 'detail'].includes(kind));
  expect(createBlockTemplate('report-embed', new Set())?.props).toEqual({ bindings: {} });
});

it('ignores late input contracts and removes obsolete keys on explicit apply', async () => {
  let finish!: (x: unknown) => void;
  const slow = new Promise((resolve) => {
    finish = resolve;
  });
  const api = vi.mocked(request).mockReset();
  api
    .mockResolvedValueOnce([
      { pid: 'a', title: 'First', revision: 1 },
      { pid: 'b', title: 'Second', revision: 2 },
    ])
    .mockReturnValueOnce(slow)
    .mockResolvedValue({ fields: [] })
    .mockResolvedValueOnce({
      fields: [{ id: 'code', label: 'Order', required: true, kind: 'text' }],
    });
  const apply = vi.fn();
  render(
    <ReportBindings
      config={{ reportPid: 'a', bindings: { other: 'unused' }, locked: true }}
      modelFields={[]}
      locale="en-US"
      apply={apply}
    />,
  );
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByTestId('related-report'), { target: { value: 'b' } });
  const field = await screen.findByTestId('report-input-code');
  finish({ fields: [] });
  expect(screen.getByTestId('apply-report')).toBeDisabled();
  fireEvent.change(field, { target: { value: '$pid' } });
  fireEvent.click(screen.getByTestId('apply-report'));
  expect(apply).toHaveBeenCalledWith({
    locked: true,
    reportPid: 'b',
    reportTitle: 'Second',
    bindings: { code: '$pid' },
  });
});

it('requires complete pairs, allows one-day ranges and rejects duplicate list sources after retry', async () => {
  vi.mocked(request)
    .mockReset()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce([{ pid: 'x', title: 'Report', revision: 1 }])
    .mockResolvedValueOnce({
      fields: [
        { id: 'range', kind: 'dateRange', required: true },
        { id: 'keys', kind: 'text', multiple: true, required: false },
      ],
    });
  const apply = vi.fn();
  render(
    <ReportBindings
      config={{ reportPid: 'x' }}
      modelFields={[
        { code: 'posted', modelCode: 'm', label: 'Posted' },
        { code: 'customer', modelCode: 'm', label: 'Customer' },
      ]}
      locale="en-US"
      apply={apply}
    />,
  );
  fireEvent.click(await screen.findByText('Retry'));
  const button = screen.getByTestId('apply-report');
  fireEvent.change(await screen.findByLabelText('Start date'), { target: { value: 'posted' } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: 'posted' } });
  expect(button).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Source 1'), { target: { value: 'customer' } });
  fireEvent.click(screen.getByText('Add source field'));
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Source 2'), { target: { value: 'customer' } });
  expect(button).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('distinct');
  fireEvent.click(screen.getByLabelText('Remove source 2'));
  fireEvent.click(button);
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      bindings: { keys: ['customer'], range: { start: 'posted', end: 'posted' } },
    }),
  );
});
