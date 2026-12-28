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
it('distinguishes an inline detail from the standalone follow-up heading', async () => {
  vi.mocked(request).mockResolvedValue([record]);
  const close = vi.fn();
  const { rerender } = render(<FollowUpRecord reference="ref" manage={false} onClose={close} />);
  await screen.findByText('Central');
  expect(screen.getByRole('heading', { level: 4 }).textContent).toBe('Follow-up details');
  fireEvent.click(screen.getByRole('button', { name: 'Back to review' }));
  expect(close).toHaveBeenCalledOnce();
  rerender(<FollowUpRecord reference="ref" manage={false} />);
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Source record and follow-up');
  expect(screen.queryByText('Follow-up details')).toBeNull();
});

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

it('keeps the original group while narrowing an oversized result and clears stale evidence on restore', async () => {
  const limit = Error('TRACE_OUTPUT_LIMIT');
  vi.mocked(request)
    .mockRejectedValueOnce(limit)
    .mockResolvedValueOnce([
      {
        _source: 1,
        _origin: 1,
        _readOnly: true,
        _evidence: 'MARGINAL',
        _impact: '183',
        _comparison: {
          metric: 'Count',
          actual: '400',
          reference: 'Ledger',
          baseline: '300',
          difference: '100',
        },
        _proof: {
          inputs: 57,
          selected: 57,
          origins: 1,
          effects: 2,
          stages: [{ kind: 'unpivot', input: 57, output: 513, matched: -1 }],
        },
      },
    ])
    .mockRejectedValueOnce(limit);
  const original = {
    field: 'area',
    operator: 'eq',
    value: { kind: 'literal', value: 'North' },
    missing: 'reject',
  };
  const dataset = {
    source: { kind: 'shared', code: 'pivot', version: 7 },
    fields: [{ id: 'series', label: 'Month', type: 'string' }],
    filters: [original],
  } as unknown as Plan['ds'];
  render(<RecordActions dataset={dataset} manage={false} metric={{ field: 'paid', op: 'sum' }} />);
  expect((await screen.findByRole('alert')).textContent).toContain('512');
  fireEvent.change(screen.getByLabelText('Narrow field'), { target: { value: 'series' } });
  fireEvent.change(screen.getByLabelText('Match value'), { target: { value: 'March' } });
  fireEvent.click(screen.getByText('Narrow and retry'));
  const proof = await screen.findByTestId('trace-proof');
  expect(screen.getByTestId('published-comparison').textContent).toContain(
    'Count 400 − Ledger 300 = Difference 100',
  );
  expect(proof.textContent).toContain('Unpivot');
  expect(proof.textContent).toContain('Distinct records 1');
  expect(proof.textContent).not.toContain('366');
  const payload = JSON.parse(String(vi.mocked(request).mock.calls[1][1]?.body));
  expect(payload.dataset.filters).toEqual([
    original,
    {
      field: 'series',
      operator: 'eq',
      missing: 'reject',
      value: { kind: 'literal', value: 'March' },
    },
  ]);
  expect(dataset.filters).toHaveLength(1);
  fireEvent.click(screen.getByText('Restore scope'));
  await screen.findByRole('alert');
  expect(screen.queryByTestId('trace-proof')).toBeNull();
});

it('displays sealed, original, resolution and live amounts without browser arithmetic', async () => {
  vi.mocked(request).mockResolvedValueOnce([
    {
      ...record,
      _source: 1,
      _followUp: 'acted',
      _proof: { inputs: 1, selected: 1, origins: 1, effects: 1, stages: [] },
      _instance: { run: 'test-run', position: '1/1/24', value: '400' },
      _resolved: '325',
      _verification: {
        before: '400',
        current: '310.000000000000000001',
        delta: '-89.999999999999999999',
      },
    },
  ]);
  render(<FollowUpRecord reference="ref" manage />);
  const panel = await screen.findByTestId('trace-verification');
  expect(panel.textContent).toContain('At resolution 325');
  expect(panel.textContent).toContain('-89.999999999999999999');
  expect(screen.getByTestId('trace-proof').textContent).toContain('1/1/24');
  expect(screen.queryByText(/Mark complete/)).toBeNull();
});

it('shows one proof for the same task and restores its summary when returning', async () => {
  const source = {
    ...record,
    _proof: { inputs: 6, selected: 1, origins: 1, effects: 1, stages: [], reconciled: '325' },
  };
  vi.mocked(request).mockResolvedValue([source]);
  const dataset = {
    source: { kind: 'shared', code: 'warehouse', version: 1 },
    fields: [{ id: 'area', label: 'Area' }],
  } as Plan['ds'];
  render(<RecordActions dataset={dataset} manage={false} inline />);
  fireEvent.click(await screen.findByRole('button', { name: /View follow-up/ }));
  const detail = await screen.findByTestId('follow-record');
  expect(detail.contains(await screen.findByTestId('trace-proof'))).toBe(true);
  expect(screen.getAllByTestId('trace-proof')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Back to review' }));
  expect(screen.queryByTestId('follow-record')).toBeNull();
  expect(screen.getAllByTestId('trace-proof')).toHaveLength(1);
});
