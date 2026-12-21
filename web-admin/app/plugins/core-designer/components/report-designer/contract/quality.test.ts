import { act, renderHook, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { blank, paste } from './grid/commands';
import { newBlockReport } from './blockCommands';
import { audit, compiledFinding, inputFinding, repair, type Result } from './quality';
import { useQuality } from './QualityPanel';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./grid/GridSetup', () => ({ useLabel: () => t, buttonClass: '' }));
const t = (_: string, en: string) => en;
const make = () =>
  blank('Sales', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'orders' },
    fields: [{ id: 'amount', label: 'Amount', type: 'decimal', nullable: false }],
    grain: ['amount'],
    filters: [],
    orderBy: [],
  });
const common = { label: 'Region', kind: 'text', required: false, input: 'user' } as const;
const pass = { digest: 'ok', steps: 2, stages: 2, edges: 1 };
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
it('diagnoses input at the editor, honors lazy branches and reports the first failing formula once', () => {
  const d = make();
  expect(inputFinding(d, { text: '=A1+', r: 0, c: 1 }, t)?.where).toBe('B1');
  paste(d, { r: 0, c: 0 }, '3\t=IF(A1=0,1/0,A1)\t=1/0\t=C1+2');
  expect(audit(d, t)).toEqual([]);
  d.policy.divisionByZero = 'error';
  expect(audit(d, t).map((x) => x.where)).toEqual(['C1']);
});
it('repairs a table header from its field, never guesses missing bindings or mutates the document', () => {
  const d = newBlockReport(make());
  const table = d.layout.blocks.find((b) => b.kind === 'table')!;
  table.columns[0].label = ' ';
  const findings = audit(d, t);
  expect(findings.map((x) => x.fix?.caption)).toEqual(['Amount']);
  expect(audit(repair(d, findings), t)).toEqual([]);
  expect(table.columns[0].label).toBe(' ');
  table.columns[0].field = 'missing';
  expect(audit(d, t).every((x) => x.area === 'binding' && !x.fix)).toBe(true);
  expect(audit(d, t).length).toBeGreaterThan(0);
});
it('offers only unambiguous source repairs and locates a broken action operand', () => {
  const d = make();
  d.parameters = [{ ...common, id: 'one' }];
  d.panel = {
    columns: 1,
    controls: [{ parameter: 'one', span: 2, widget: 'auto' }],
    rules: [
      {
        event: 'change',
        conditions: [],
        actions: [
          { kind: 'set', parameter: 'one', value: { fromKind: 'parameter', parameter: 'removed' } },
        ],
      },
    ],
  };
  const findings = audit(d, t);
  expect(findings.filter((f) => f.fix)).toHaveLength(2);
  expect(findings.find((f) => f.code === 'PANEL_PARAMETER')?.target).toMatchObject({
    field: 'actions/0/value',
  });
  const fixed = repair(d, findings);
  expect(fixed.panel?.rules[0].source).toBe('one');
  expect(fixed.panel?.controls[0].span).toBe(1);
  expect(audit(fixed, t).some((f) => f.warning)).toBe(true);
  d.parameters.push({ ...common, id: 'two' });
  expect(audit(d, t).find((f) => f.code === 'PANEL_SOURCE')?.fix).toBeUndefined();
});
it('locates default dependency cycles and missing chart fields', () => {
  const d = make();
  d.parameters = [
    { ...common, id: 'a', defaultFrom: 'b' },
    { ...common, id: 'b', defaultFrom: 'a' },
  ];
  d.panel = {
    columns: 2,
    controls: d.parameters.map((p) => ({ widget: 'auto', parameter: p.id, span: 1 })),
    rules: [],
  };
  expect(audit(d, t).map((x) => x.target)).toEqual([
    { kind: 'panel-control', index: 0 },
    { kind: 'panel-control', index: 1 },
  ]);
  d.charts = [
    {
      id: 'map',
      mark: 'scatter',
      title: 'Map',
      color: '#111111',
      dataset: 'orders',
      aggregate: 'sum',
      levels: ['amount'],
      field: 'amount',
      channels: { x: 'gone' },
      group: 'sales',
    },
  ];
  expect(audit(d, t)).toContainEqual(
    expect.objectContaining({ area: 'binding', target: { kind: 'report-chart', index: 0 } }),
  );
  const diagnostic = { code: 'MEASURE_FIELD', pointer: '/datasets/0/fields/0' };
  expect(compiledFinding(d, { ...pass, diagnostic }, t)?.target).toMatchObject({
    dataset: 'orders',
  });
});
it('cancels superseded checks, rejects stale results and blocks offline or failed checks', async () => {
  vi.useFakeTimers();
  let resolve!: (v: Result) => void;
  const mock = vi.mocked(request);
  mock
    .mockImplementationOnce(
      () =>
        new Promise<Result>((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValueOnce(pass)
    .mockRejectedValueOnce(Error('offline'));
  const doc = make();
  const h = renderHook(
    ({ code, online }: { code: string; online: boolean }) =>
      useQuality(doc, code, undefined, online),
    {
      initialProps: { code: 'a', online: true },
    },
  );
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(401);
    });
  expect(mock).not.toHaveBeenCalled();
  await tick();
  h.rerender({ code: 'b', online: true });
  expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await tick();
  expect(h.result.current.ready).toBe(true);
  await act(async () => {
    resolve({ ...pass, diagnostic: { code: 'SCHEMA', pointer: '' } });
    await Promise.resolve();
  });
  expect(h.result.current.ready).toBe(true);
  act(() => h.result.current.retry());
  expect(h.result.current.ready).toBe(false);
  await tick();
  expect(h.result.current.status).toContain('failed');
  h.rerender({ code: 'b', online: false });
  await tick();
  expect(mock).toHaveBeenCalledTimes(3);
  expect(h.result.current.ready).toBe(false);
});
