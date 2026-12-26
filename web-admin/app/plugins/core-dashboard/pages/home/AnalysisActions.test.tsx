import { fireEvent, render, screen, cleanup, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { AnswerEvidence } from './AnswerEvidence';
import type { Plan } from './exploration';
import { FollowUpRecord, RecordActions } from './AnalysisActions';
vi.mock(
  '~/plugins/core-designer/components/report-designer/services/reportDesignerService',
  () => ({ request: vi.fn() }),
);
vi.mock('~/plugins/core-designer/components/report-designer/contract/GrantPicker', () => ({
  GrantPicker: () => null,
}));
vi.mock('~/plugins/core-designer/components/report-designer/contract/grid/GridSetup', () => ({
  useLabel: () => (_: string, en: string) => en,
  buttonClass: '',
  inputClass: '',
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const record = {
  _task: 'ref',
  _reference: 'short',
  _followUp: 'pending',
  _fields: [{ label: 'Area', id: 'area' }],
  area: 'Central',
};
it('rechecks the opaque task and masks the old record on permission loss', async () => {
  vi.mocked(request).mockResolvedValueOnce([record]).mockRejectedValueOnce(Error('withdrawn'));
  render(<FollowUpRecord reference="ref" manage={false} />);
  await screen.findByText('Central');
  expect(request).toHaveBeenCalledWith(
    '/api/report-portal/explore/follow-up',
    expect.objectContaining({ body: JSON.stringify({ action: 'OPEN', pid: 'ref' }) }),
  );
  fireEvent.click(screen.getByText('Refresh follow-up'));
  await screen.findByRole('alert');
  expect(screen.queryByText('Central')).toBeNull();
});
it('ignores a prior response after the tab loses access', async () => {
  let accept!: (rows: unknown[]) => void;
  vi.mocked(request)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve;
      }),
    )
    .mockRejectedValueOnce(Error('denied'));
  render(<FollowUpRecord reference="ref" manage />);
  fireEvent.focus(window);
  await screen.findByRole('alert');
  await act(async () => {
    accept([record]);
  });
  expect(screen.queryByText('Central')).toBeNull();
});

vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
it('explains an ambiguous trace and blocks the action before reading records', async () => {
  vi.mocked(request).mockRejectedValueOnce(Error('AMBIGUOUS_RECORD'));
  const p = {
    sort: 'source',
    top: 0,
    rows: ['area'],
    columns: [],
    ds: {
      source: { kind: 'shared', code: 'orders', version: 2 },
      fields: [{ id: 'area', label: 'Area' }],
      grain: ['area'],
      filters: [],
    },
    measures: [{ id: 'sales', label: 'Sales' }],
  } as unknown as Plan;
  render(
    <AnswerEvidence
      p={p}
      result={{
        groups: [1, 2, 3, 4, 99].map((n) => ({ key: [String(n)], values: { sales: n } })),
        totals: { sales: 109 },
      }}
    />,
  );
  fireEvent.click(screen.getByText('Explain deviations and sources'));
  await screen.findByText(/prevent unique tracing/);
  expect((screen.getByText('Inspect source records') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByTestId('record-actions')).toBeNull();
});
it('keeps ambiguous contributions visible without an action or record link', async () => {
  vi.mocked(request).mockResolvedValueOnce([
    {
      _readOnly: true,
      _source: 2,
      _row: 1,
      _keys: ['Area · West'],
      _metric: 'paid',
      _total: '25.01',
      _without: '0.01',
      _impact: '25',
    },
  ]);
  const dataset = {
    source: { kind: 'shared', code: 'orders', version: 1 },
    fields: [{ id: 'paid', label: 'Paid' }],
  } as Plan['ds'];
  render(<RecordActions dataset={dataset} manage={false} metric={{ op: 'sum', field: 'paid' }} />);
  await screen.findByText('Read only');
  expect(screen.getByTestId('contribution').textContent).toContain('25.01 → 0.01');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText(/Create follow-up/)).toBeNull();
});

it('offers a scoped retry after a trace limit without rendering internal details', async () => {
  vi.mocked(request)
    .mockRejectedValueOnce(Object.assign(new Error('private'), { name: 'TRACE_INPUT_LIMIT' }))
    .mockResolvedValueOnce([
      { _readOnly: true, _source: 1, _row: 1, _evidence: 'MARGINAL', _impact: '183' },
    ]);
  const dataset = {
    source: { kind: 'shared', code: 'orders', version: 1 },
    fields: [],
  } as unknown as Plan['ds'];
  render(<RecordActions dataset={dataset} manage={false} />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('128');
  expect(alert.textContent).not.toContain('private');
  fireEvent.click(screen.getByRole('button', { name: 'Retry trace' }));
  expect((await screen.findByTestId('trace-evidence')).textContent).toContain('do not sum');
  expect(screen.queryByRole('link')).toBeNull();
});
