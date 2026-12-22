import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { blank } from './grid/commands';
import { newBlockReport } from './blockCommands';
import { propose } from './dialogEdits';
import { instructions } from './dialogAgent';
import { Dialogue } from './Dialogue';
import { empty, record, travel } from './history';
const request = vi.hoisted(() => vi.fn());
vi.mock('../services/reportDesignerService', () => ({ request }));
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const l = (_: string, en: string) => en;
const grid = blank('Sales', {
  id: 'main',
  source: { kind: 'model', modelCode: 'private_orders' },
  fields: [
    { id: 'region', label: 'Region', type: 'string', nullable: false },
    { id: 'product', label: 'Product', type: 'string', nullable: false },
    { id: 'amount', label: 'Amount', type: 'decimal', nullable: false },
  ],
  grain: ['region'],
  filters: [
    {
      field: 'product',
      operator: 'eq',
      value: { kind: 'literal', value: 'private-filter' },
      missing: 'reject',
    },
  ],
  orderBy: [],
});
const doc = newBlockReport(grid);
it('chains block edits and travels over a batch as one action', () => {
  const a = propose(
    doc,
    '添加分组表 Region,Amount；区块3按Product,Region分组；添加交叉表 Region,Product,Amount；区块4交换行列',
    l,
  );
  expect(a.next.layout).toMatchObject({
    blocks: [
      {},
      {},
      { groups: [{ field: 'product' }, { field: 'region' }] },
      { rows: ['product'], columns: ['region'] },
    ],
  });
  const b = propose(
    a.next,
    'add bar Region,Amount\nchange to line\nblock 5 move 1\nremove block 4',
    l,
  );
  expect(b.next.layout).toMatchObject({
    blocks: [{ kind: 'chart', series: [{ mark: 'line' }] }, {}, {}, { kind: 'crossTab' }],
  });
  expect(doc.layout.blocks).toHaveLength(2);
  const log = record(empty, doc, b.next, 'dialogue');
  const undo = travel(log, b.next, -1)!;
  expect(undo.doc).toEqual(doc);
  expect(travel(undo.log, doc, 1)?.doc).toEqual(b.next);
});
it('preserves stable measure ids when revising a derived calculation', () => {
  const a = propose(
    grid,
    'metric Sales=sum(Amount);metric Half=[Sales]/2;B2 measure Half;C2 =B2+1',
    l,
  );
  const b = propose(a.next, '修改指标 Half=[Sales]/4；C2 =B2*3', l);
  expect(b.next.measures[1].id).toBe(a.next.measures[1].id);
  expect(b.changes[1]).toEqual({ target: 'C2', before: '=B2+1', after: '=B2*3' });
  expect(b.next.layout).toMatchObject({
    cells: [{ content: { measure: a.next.measures[1].id } }, { content: { kind: 'formula' } }],
  });
});
it('never partially applies unknown commands, ambiguous references, cyclic cells or missing calendars', () => {
  for (const bad of [
    'A1 =A1',
    'B2 yoy C2',
    'A1 =D9',
    'Z999 set outside',
    'publish report',
    'A2 dimension Unknown',
  ]) {
    expect(() => propose(grid, 'title Changed;' + bad, l)).toThrow();
    expect(grid.title).toBe('Sales');
  }
  const duplicate = structuredClone(grid);
  duplicate.datasets[0].fields[1].label = 'Region';
  expect(() => propose(duplicate, 'A1 dimension Region', l)).toThrow();
  expect(() => propose(grid, 'title Sales', l)).toThrow('UNCHANGED');
  expect(() => propose(grid, 'portrait;'.repeat(17), l)).toThrow('LIMIT');
});
it('edits native charts without touching unrelated bindings', () => {
  const a = propose(grid, 'add interactive bar Region,Amount;interactive 1 to pie', l);
  expect(a.next.charts?.[0]).toMatchObject({ field: 'amount', levels: ['region'], mark: 'pie' });
  expect(propose(a.next, 'remove interactive 1', l).next).toEqual(grid);
});
it('limits the model context to display metadata and compiles translated commands before applying', async () => {
  const input = 'Show order amounts by region';
  const payload = instructions(doc, input);
  expect(JSON.stringify(payload)).not.toMatch(/private-filter|private_orders|Sales/);
  request
    .mockResolvedValueOnce({ success: true, content: 'add bar Region,Amount' })
    .mockResolvedValueOnce({ steps: 2, edges: 1, stages: 1 });
  const apply = vi.fn();
  render(<Dialogue doc={doc} code="Example" apply={apply} disabled={false} />);
  fireEvent.click(screen.getByText(/Edit by conversation/));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: input } });
  fireEvent.click(screen.getByText('Propose changes'));
  await screen.findByTestId('dialog-diff');
  expect(request.mock.calls[0][0]).toBe('/api/meta/ai/generate');
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(payload);
  expect(request.mock.calls[1][0]).toBe('/api/report-definitions/compile?code=Example');
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Apply to draft'));
  expect(apply.mock.calls[0][0]).toEqual(JSON.parse(request.mock.calls[1][1].body));
});
it('drops late compilations when the active draft changes', async () => {
  let resolve!: (v: unknown) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const props = { doc, code: 'Example', apply: vi.fn(), disabled: false };
  const { rerender } = render(<Dialogue {...props} />);
  fireEvent.click(screen.getByText(/Edit by conversation/));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'portrait' } });
  fireEvent.click(screen.getByText('Propose changes'));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  rerender(<Dialogue {...props} doc={{ ...doc, title: 'Changed' }} />);
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => resolve({ steps: 1, edges: 0, stages: 1 }));
  expect(screen.queryByTestId('dialog-diff')).toBeNull();
});
it('rejects producer diagnostics and unrecognized model output', async () => {
  request
    .mockResolvedValueOnce({ diagnostic: { code: 'INVALID' } })
    .mockResolvedValueOnce({ success: true, content: 'title Changed;publish' });
  render(<Dialogue doc={doc} code="Example" apply={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getByText(/Edit by conversation/));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'portrait' } });
  fireEvent.click(screen.getByText('Propose changes'));
  await screen.findByText(/Compilation failed/);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Propose changes'));
  await screen.findByText(/Check positions/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('dialog-diff')).toBeNull();
});

it('keeps the draft and question on provider timeout and retries without applying', async () => {
  const apply = vi.fn();
  const before = structuredClone(doc);
  render(<Dialogue doc={doc} code="RetryReport" apply={apply} disabled={false} />);
  fireEvent.click(document.querySelector('summary')!);
  fireEvent.click(screen.getByRole('checkbox'));
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'Rename to Revenue' } });
  request.mockImplementationOnce(
    (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('TIMEOUT')));
      }),
  );
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: /Propose changes/ }));
    await act(() => vi.advanceTimersByTimeAsync(30001));
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByRole('alert')).toBeVisible();
  expect(box).toHaveValue('Rename to Revenue');
  expect(screen.queryByTestId('dialog-diff')).toBeNull();
  request.mockResolvedValueOnce({ success: true, content: 'publish without confirmation' });
  fireEvent.click(screen.getByRole('button', { name: /Propose changes/ }));
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  expect(box).toHaveValue('Rename to Revenue');
  request
    .mockResolvedValueOnce({ success: true, content: 'title Revenue' })
    .mockResolvedValueOnce({ steps: 1 });
  fireEvent.click(screen.getByRole('button', { name: /Propose changes/ }));
  expect(await screen.findByTestId('dialog-diff')).toHaveTextContent('Revenue');
  expect(doc).toEqual(before);
  expect(apply).not.toHaveBeenCalled();
});
