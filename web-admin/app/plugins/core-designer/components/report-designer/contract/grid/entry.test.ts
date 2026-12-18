import { expect, it } from 'vitest';
import { evaluate, fresh, paste, type Form } from './entry';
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
