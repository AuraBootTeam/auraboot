import { readFileSync } from 'node:fs';
import { it, expect, vi, beforeEach } from 'vitest';
import type { BlockReport, CellGridReport } from './report';
import { audit, repair, type Finding } from './quality';
import {
  assess,
  bindings,
  rebind,
  review,
  parseCheck,
  importBinding,
  consequences,
  suggestCheck,
} from './repairReview';
import { request } from '../services/reportDesignerService';
import { record, travel, empty } from './history';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
const t = (_: string, en: string) => en;
function sample<T>(name: string): T {
  return JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/' + name + '.json', 'utf8'),
  );
}
const ok = { digest: 'plan', steps: 3, edges: 2, stages: 2 };
const compile = vi.mocked(request);
beforeEach(() => {
  compile.mockReset();
});

it('allows only explicit numeric replacements within the chart dataset and leaves the source immutable', () => {
  const doc = sample<BlockReport>('charts.block');
  const original = structuredClone(doc);
  doc.charts![0].field = 'missing';
  const problem = importBinding(doc, t)!.items[0];
  const slots = bindings(doc, problem, t);
  expect(slots[0].options.map((o) => o.id)).toEqual(['e2et_order_amount']);
  expect(rebind(problem, slots, [])).toBeUndefined();
  expect(rebind(problem, slots, ['e2et_order_title'])).toBeUndefined();
  expect(repair(doc, [rebind(problem, slots, ['e2et_order_amount'])!])).toEqual(original);
  expect(doc.charts![0].field).toBe('missing');
  expect(importBinding({} as BlockReport, t)).toBeUndefined();
});
it('replaces only the matching table column with a choice on the original dataset', () => {
  const doc = sample<BlockReport>('orderList.block');
  const original = structuredClone(doc);
  const table = doc.layout.blocks.find((b) => b.kind === 'table')!;
  const field = table.columns[0].field;
  table.columns[0].field = 'missing';
  const problem = importBinding(doc, t)!.items[0];
  expect(repair(doc, [rebind(problem, bindings(doc, problem, t), [field])!])).toEqual(original);
});
it('binds a grid dimension without replacing its scope, formatting or neighbors', () => {
  const doc = sample<CellGridReport>('budget.cellgrid');
  const original = structuredClone(doc);
  const dimension = doc.layout.cells.find((c) => c.content.kind === 'dimension')!.content;
  if (dimension.kind !== 'dimension') throw Error();
  const saved = dimension.field;
  dimension.field = 'gone';
  const problem = importBinding(doc, t)!.items[0];
  expect(repair(doc, [rebind(problem, bindings(doc, problem, t), [saved])!])).toEqual(original);
});
function broken() {
  const doc = sample<BlockReport>('charts.block');
  doc.charts![0].title = '';
  doc.title = ' ';
  return { doc, items: audit(doc, t).filter((f) => f.fix) };
}
it('compiles both snapshots, groups a batch into a single undo step and sends only categories and counts to Agent', async () => {
  const { doc, items } = broken();
  const controller = new AbortController();
  compile
    .mockResolvedValueOnce({
      ...ok,
      digest: undefined,
      diagnostic: { code: 'TITLE', pointer: '/title' },
    })
    .mockResolvedValueOnce(ok)
    .mockResolvedValueOnce({ success: true, content: 'layout' });
  const checked = await review(doc, 'A B', items, t, controller.signal);
  expect(checked.decision).toBe('ok');
  expect(checked.delta.count).toBeGreaterThanOrEqual(2);
  expect(compile.mock.calls[0][0]).toBe('/api/report-definitions/compile?code=A%20B');
  expect(compile.mock.calls[0][1]?.body).toBe(JSON.stringify(doc));
  expect(compile.mock.calls[1][1]?.body).toBe(JSON.stringify(checked.next));
  expect(compile.mock.calls[1][1]?.signal).toBe(controller.signal);
  const log = record(empty, doc, checked.next, 'repair');
  expect(travel(log, checked.next, -1)?.doc).toEqual(doc);
  expect(await suggestCheck(checked, items, controller.signal)).toBe('layout');
  const body = String(compile.mock.calls[2][1]?.body);
  expect(body).not.toContain('e2et_order');
  expect(body).not.toContain('regional');
  expect(parseCheck('layout\nremove block 1')).toBeUndefined();
  expect(parseCheck('{"operation":"apply"}')).toBeUndefined();
});
it('blocks invalid candidates and incomplete compiler responses', async () => {
  const { doc, items } = broken();
  const signal = new AbortController().signal;
  compile.mockResolvedValueOnce(ok).mockResolvedValueOnce({
    ...ok,
    digest: undefined,
    diagnostic: { code: 'REF', pointer: '/charts/0' },
  });
  expect((await review(doc, 'A', items, t, signal)).decision).toBe('compile');
  compile.mockResolvedValueOnce({}).mockResolvedValueOnce(ok);
  await expect(review(doc, 'A', items, t, signal)).rejects.toThrow('INCOMPLETE');
  expect(doc.title).toBe(' ');
});
it('rejects semantic actions in bulk and detects a new issue even if the count is unchanged', async () => {
  const { doc, items } = broken();
  items[0].fix!.manual = true;
  await expect(review(doc, 'A', items, t, new AbortController().signal)).rejects.toThrow(
    'SELECTION',
  );
  expect(compile).not.toHaveBeenCalled();
  expect(assess(items, [{ ...items[0], message: 'new' }], items)).toBe('regression');
  expect(assess(items, items, items)).toBe('unresolved');
  expect(assess([items[0], items[0]], [items[0]], [items[0]])).toBe('ok');
});
it('deduplicates downstream nodes and avoids claiming zero impact on truncated graphs', () => {
  const doc = sample<BlockReport>('charts.block');
  const items: Finding[] = [
    {
      area: 'layout',
      target: { kind: 'canvas', id: doc.layout.blocks[0].id },
      where: 'A',
      message: 'B',
    },
  ];
  const inspection = {
    nodes: [
      { operation: 'BLOCK', sourceIndex: 0 },
      { operation: 'LAYOUT', inputs: [0] },
      { operation: 'LAYOUT', inputs: [0, 1] },
    ],
  };
  expect(consequences(doc, { ...ok, inspection }, items, t)?.map((n) => n.index)).toEqual([1, 2]);
  expect(
    consequences(doc, { ...ok, inspection: { ...inspection, truncated: true } }, items, t),
  ).toBeUndefined();
});
