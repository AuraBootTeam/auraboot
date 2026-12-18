import { expect, it } from 'vitest';
import {
  entryUrl,
  readEntryLink,
  recoverDecision,
  approvalCount,
  evaluate,
  fresh,
  paste,
  type Form,
  entryMatrix,
  importSpace,
} from './entry';
const form: Form = {
  config: {
    review: true,
    tables: [
      {
        dataset: 'order',
        title: 'Order',
        single: true,
        columns: [{ field: 'code', required: true, initial: 'A' }],
      },
      {
        dataset: 'lines',
        title: 'Lines',
        single: false,
        link: { master: 'code', detail: 'parent' },
        columns: [
          { field: 'parent', required: true },
          { field: 'qty', required: true },
          { field: 'unit', required: true },
          { field: 'sum', required: true, formula: { op: 'multiply', left: 'qty', right: 'unit' } },
        ],
      },
    ],
  },
  fields: {},
};
const [master, detail] = form.config.tables;
it('ignores calculated and linked clipboard values and recomputes decimal rows', () => {
  const data = paste(
    detail,
    [],
    [
      ['B', '0.1', '3', '999'],
      ['C', '4', '2', '999'],
    ],
    0,
    0,
  );
  const result = evaluate(form, { order: [fresh(master)], lines: data });
  expect(result.lines.map((r) => [r.values.parent, r.values.sum])).toEqual([
    ['A', '0.3'],
    ['A', '8'],
  ]);
  expect(data[0].values.sum).toBe('');
});
it('rejects oversized pastes without mutating existing rows', () => {
  const rows = [fresh(master)];
  expect(() => paste(master, rows, [['X'], ['Y']], 0, 0)).toThrow();
  expect(rows[0].values.code).toBe('A');
  expect(() => paste(detail, [], [['X', 'Y']], 0, 3)).toThrow();
});

it('shares the 300 row limit across master and details and preserves zero values', () => {
  const rows = { order: [fresh(master)], lines: [fresh(detail)] };
  expect(importSpace(detail, rows)).toEqual({ start: 0, limit: 299, capacity: 299 });
  expect(importSpace(detail, rows, true).start).toBe(1);
  rows.lines[0].values.qty = 0;
  expect(importSpace(detail, rows).capacity).toBe(298);
  rows.lines = Array.from({ length: 299 }, () => fresh(detail));
  expect(importSpace(detail, rows).capacity).toBe(0);
  expect(importSpace(master, rows).capacity).toBe(1);
});

const matrix = (rows: string, capacity = 300) =>
  entryMatrix(
    new DOMParser().parseFromString(
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="str"><v>Amount</v></c></row>' +
        rows +
        '</sheetData></worksheet>',
      'application/xml',
    ),
    'Budget',
    ['Area'],
    ['Area', 'Amount'],
    capacity,
  );

it('accepts the boundary and reports the first row over the available space', () => {
  const body = Array.from(
    { length: 300 },
    (_, i) => '<row r="' + (i + 2) + '"><c r="B' + (i + 2) + '"><v>' + i + '</v></c></row>',
  ).join('');
  expect(matrix(body).at(-1)).toEqual(['', '299']);
  expect(() => matrix(body, 299)).toThrow(
    expect.objectContaining({ sheet: 'Budget', cell: 'A301', reason: 'CAPACITY' }),
  );
});
it.each([
  ['<c r="B2"><f>1+1</f></c>', 'FORMULA', 'B2'],
  ['<c r="B2" t="b"><v>2</v></c>', 'VALUE', 'B2'],
  ['<c r="B2" t="s"><v>100</v></c>', 'VALUE', 'B2'],
  ['<c r="C2"/>', 'COLUMN', 'C2'],
  ['<c r="A3"/>', 'ADDRESS', 'A2'],
  ['<c r="B2"/><c r="B2"/>', 'ADDRESS', 'B2'],
])('reports the exact source location for %s', (xml, reason, cell) => {
  expect(() => matrix('<row r="2">' + xml + '</row>')).toThrow(
    expect.objectContaining({ reason, cell }),
  );
});

it('counts completed approval tasks since the latest submission only', () => {
  const actions = (...names: string[]) => names.map((action) => ({ action }));
  expect(
    approvalCount(actions('APPROVE', 'REMIND', 'APPROVE', 'SUBMIT', 'REJECT', 'APPROVE', 'SUBMIT')),
  ).toBe(2);
  expect(approvalCount(actions('SUBMIT', 'REJECT', 'APPROVE', 'SUBMIT'))).toBe(0);
  expect(approvalCount(actions('APPROVE', 'APPROVE'))).toBeUndefined();
});

it('replays a lost decision acknowledgement once and never retries a domain error', async () => {
  const attempts: string[] = [];
  const body = JSON.stringify({ action: 'APPROVE', requestId: 'same', expected: 2 });
  const result = await recoverDecision(body, async (data) => {
    attempts.push(data);
    if (attempts.length === 1) throw new TypeError('Disconnected');
    return 'APPROVED';
  });
  expect(result).toBe('APPROVED');
  expect(attempts).toEqual([body, body]);
  for (const error of [new Error('ENTRY_REPLAY'), new TypeError('Disconnected')]) {
    const calls: string[] = [];
    await expect(
      recoverDecision(body, async (data) => {
        calls.push(data);
        throw error;
      }),
    ).rejects.toBe(error);
    expect(calls).toHaveLength(error instanceof TypeError ? 2 : 1);
  }
});

it('routes saved entries and new annual assignments only to the requested generation', () => {
  const entryId = '0518abf9-362c-49ba-abb4-117cc543f327';
  const search = new URL(
    entryUrl('one', { generation: 3, period: '2026-10', entryId }),
    'https://example.org',
  ).search;
  expect(readEntryLink(search, 3)).toEqual({ period: '2026-10', id: entryId });
  expect(readEntryLink(search, 4)).toBeNull();
  expect(readEntryLink(search + '&entryId=' + entryId, 3)).toBeNull();
  expect(readEntryLink(search.replace('2026-10', '2026-13'), 3)).toBeNull();
  expect(readEntryLink('?entryPeriod=2027&entryGeneration=3', 3)).toEqual({
    period: '2027',
    id: undefined,
  });
  expect(readEntryLink('?jobs=1', 3)).toBeUndefined();
});
