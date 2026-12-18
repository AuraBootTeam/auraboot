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
    .mockResolvedValue({fields:[]})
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

it('keeps unsupported required inputs blocked after retry', async () => {
  vi.mocked(request)
    .mockReset()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce([{ pid: 'x', title: 'Report', revision: 1 }])
    .mockResolvedValueOnce({ fields: [{ id: 'range', kind: 'dateRange', required: true }] });
  render(
    <ReportBindings config={{ reportPid: 'x' }} modelFields={[]} locale="en-US" apply={vi.fn()} />,
  );
  fireEvent.click(await screen.findByText('Retry'));
  expect(await screen.findByText(/unsupported/)).toBeVisible();
  expect(screen.getByTestId('apply-report')).toBeDisabled();
});
