import { expect, it } from 'vitest';
import {
  entryFlag,
  alternateHeaders,
  correctImport,
  entryCode,
  entryLabel,
  moveEntry,
  entryIssues,
  templateParts,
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
  expect(readEntryLink('?entryPeriod=2027-09&entryGeneration=3', 3)?.period).toBe('2027-09');
  expect(readEntryLink('?entryPeriod=2027&entryGeneration=3', 3)).toEqual({
    period: '2027',
    id: undefined,
  });
  expect(readEntryLink('?jobs=1', 3)).toBeUndefined();
});

function regions(): Form {
  const source = {
    dataset: 'input',
    single: false,
    title: 'A/B',
    unique: 'value',
    columns: [{ field: 'value', required: true, minimum: 0 }],
  };
  const totals: Form['config']['tables'][number] = {
    dataset: 'out',
    single: true,
    title: 'A/B',
    columns: [
      { field: 'total', required: true, region: { dataset: 'input', field: 'value', mode: 'sum' } },
      {
        field: 'size',
        required: true,
        region: { dataset: 'input', field: 'value', mode: 'count' },
      },
    ],
  };
  const amount = { label: 'Amount', type: 'decimal' as const, nullable: false };
  return {
    config: { review: false, tables: [source, totals] },
    fields: {
      input: { value: { ...amount, id: 'value' } },
      out: { total: { ...amount, id: 'total' }, size: { ...amount, id: 'size' } },
    },
  };
}
it('computes exact area totals, counts nonblank values and ignores pasted overwrites', () => {
  const f = regions();
  const [a, b] = f.config.tables;
  const rows = {
    input: paste(a, [], [['0.1'], ['0.2'], ['']], 0, 0),
    out: paste(b, [], [['999', '999']], 0, 0),
  };
  const result = evaluate(f, rows);
  expect(result.out[0].values).toEqual({ total: '0.3', size: 2 });
  expect(rows.out[0].values).toEqual({ total: '', size: '' });
  expect(entryIssues(f, result)).toEqual([{ ti: 0, i: 2, j: 0, reason: 'required' }]);
});
it('identifies all offending coordinates, normalizes numeric uniqueness and rejects invalid numbers', () => {
  const f = regions(),
    [a, b] = f.config.tables;
  const rows = evaluate(f, {
    input: paste(a, [], [['1'], ['1.00'], ['-2'], ['1e99999']], 0, 0),
    out: [fresh(b)],
  });
  expect(entryIssues(f, rows)).toEqual([
    { ti: 0, i: 1, j: 0, reason: 'duplicate' },
    { ti: 0, i: 2, j: 0, reason: 'range' },
    { ti: 0, i: 3, j: 0, reason: 'type' },
    { ti: 1, i: 0, j: 0, reason: 'required' },
  ]);
});
it('propagates changed values by row and flags unequal region sizes', () => {
  const f = regions(),
    [a, b] = f.config.tables;
  b.columns[0].region!.mode = 'row';
  const data = evaluate(f, { input: paste(a, [], [['4'], ['5']], 0, 0), out: [fresh(b)] });
  expect(data.out[0].values.total).toBe('4');
  expect(entryIssues(f, data)).toEqual([{ ti: 1, i: 0, j: 0, reason: 'size' }]);
  data.input.pop();
  data.input[0].values.value = '7';
  const next = evaluate(f, data);
  expect(next.out[0].values.total).toBe('7');
  expect(entryIssues(f, next)).toEqual([]);
});
it('disambiguates identical sheet titles and column labels', () => {
  const parts = templateParts(regions());
  expect(parts.map((x) => x.sheet)).toEqual(['1-A_B', '2-A_B']);
  expect(parts[1].headers).toEqual(['1 · Amount', '2 · Amount']);
});

it('keeps both boolean polarities through localized paste and preview', () => {
  const f = regions(),
    [a, b] = f.config.tables;
  f.fields.input.value.type = 'boolean';
  b.columns[0].region!.mode = 'row';
  f.fields.out.total.type = 'boolean';
  const input = paste(
    a,
    [],
    [['否'], ['Yes'], ['FALSE'], ['1'], ['0'], ['是'], ['NO'], ['']],
    0,
    0,
  );
  const next = evaluate(f, { input, out: input.map(() => fresh(b)) });
  expect(next.out.map((r) => r.values.total)).toEqual([
    'false',
    'true',
    'false',
    'true',
    'false',
    'true',
    'false',
    '',
  ]);
  expect(next.out[0].values.size).toBe(7);
  expect(entryLabel(false, f.fields.input.value, (_, en) => en)).toBe('No');
  expect(entryLabel(true, f.fields.input.value, (cn) => cn)).toBe('是');
  expect(entryLabel('true', { ...f.fields.input.value, type: 'string' }, (cn) => cn)).toBe('true');
  expect(entryFlag('unknown')).toBe('unknown');
});
it('keeps row identity while reordering, re-evaluates positional links and flags duplicate keys without a column', () => {
  const f = regions(),
    [a, b] = f.config.tables;
  b.columns[0].region!.mode = 'row';
  const input = paste(a, [], [['4'], ['6']], 0, 0);
  const next = evaluate(f, { input: moveEntry(input, 1, -1), out: [fresh(b), fresh(b)] });
  expect(next.input[0].key).toBe(input[1].key);
  expect(next.out.map((x) => x.values.total)).toEqual(['6', '4']);
  expect(moveEntry(input, 0, -1)).toBe(input);
  next.input[1].key = next.input[0].key;
  expect(entryIssues(f, next)).toContainEqual({ ti: 0, i: 1, j: -1, reason: 'rowKey' });
});

const state = {
  id: 'state',
  label: '状态',
  type: 'string' as const,
  nullable: false,
  labels: { 'en-US': 'Status' },
  options: [
    { code: 'a', label: '启用', labels: { 'en-US': 'Enabled' } },
    { code: 'b', label: '关闭', labels: { 'en-US': 'Disabled' } },
  ],
};
const orders: Form = {
  config: {
    review: false,
    tables: [
      {
        dataset: 'orders',
        title: 'Orders',
        single: false,
        columns: [{ field: 'state', required: true, choices: ['a', 'b'] }],
      },
    ],
  },
  fields: { orders: { state } },
};
it('recognizes localized headers and unambiguous values without exposing unknown codes', () => {
  expect(alternateHeaders(orders, 0)).toEqual([['状态'], ['状态'], ['Status']]);
  expect(entryCode(state, ' 启用 ')).toBe('a');
  expect(entryLabel('a', state, (_, en) => en)).toBe('Enabled');
  expect(entryLabel('private', state, (_, en) => en)).toBe('Invalid choice');
  const ambiguous = { ...state, options: state.options.map((o) => ({ ...o, label: '重复' })) };
  expect(entryCode(ambiguous, '重复')).toBe('重复');
  expect(entryCode(ambiguous, 'b')).toBe('b');
});
it('limits corrections to matching errors in imported rows and leaves the draft intact', () => {
  const next = {
    orders: ['bad', 'bad', 'bad', 'other', 'b'].map((state, i) => ({
      key: String(i),
      values: { state },
    })),
  };
  const proposal = { next, changes: [{ sheet: 'Orders', start: 1, count: 4, replace: false }] };
  const issues = entryIssues(orders, next);
  expect(correctImport(orders, proposal, issues[0], 'Enabled', true)).toBe(proposal);
  for (const all of [false, true]) {
    const changed = correctImport(orders, proposal, issues[1], 'Enabled', all);
    expect(changed.next.orders.map((r) => r.values.state)).toEqual([
      'bad',
      'a',
      all ? 'a' : 'bad',
      'other',
      'b',
    ]);
  }
  expect(next.orders[1].values.state).toBe('bad');
});
