import { describe, it, expect } from 'vitest';
import { blank, change, paste, validateGrid } from './commands';
import { Coordinates } from './coordinates';
import { localTrial } from './localTrial';
import { manage, view } from './workbook';
import { formulaText } from './language';
const start = { r: 0, c: 0 };
const base = blank('Orders', {
  id: 'orders',
  source: { kind: 'model', modelCode: 'order' },
  fields: [{ id: 'amount', type: 'decimal', nullable: false, label: 'Amount' }],
  grain: ['amount'],
  filters: [],
  orderBy: [],
});
function book() {
  const orders = manage(
    change(base, (d) => paste(d, start, '4\n6')),
    'rename',
    "O'Brien Sales",
  );
  return change(manage(orders, 'add', 'Summary'), (d) =>
    paste(d, start, "=SUM('O''Brien Sales'!A1:A2)\t=A1*2\t=3+4"),
  );
}
describe('workbook', () => {
  it('invalidates only the transitive dependents of a changed external range', () => {
    const doc = book(),
      idx = new Coordinates(doc.layout),
      initial = localTrial(doc, idx);
    expect(initial.evaluated).toBe(3);
    const next = view(
      change(view(doc, 0), (d) => paste(d, start, '8')),
      1,
    );
    const after = localTrial(next, new Coordinates(next.layout), initial);
    expect(after).toMatchObject({ evaluated: 2, reused: 1 });
    expect(after.values.get(idx.get({ r: 0, c: 1 })!.id)).toEqual({ kind: 'number', value: '28' });
    expect(localTrial(next, new Coordinates(next.layout), after)).toMatchObject({
      evaluated: 0,
      reused: 3,
    });
  });
  it('preserves identity when renaming and reordering sheets', () => {
    const moved = manage(manage(view(book(), 0), 'rename', 'East Sales'), 'right');
    const summary = view(moved, 0),
      idx = new Coordinates(summary.layout),
      content = idx.get(start)!.content;
    if (content.kind !== 'formula') throw Error('missing formula');
    expect(formulaText(content.expr, idx)).toContain("'East Sales'!");
  });
  it('rejects dangling references, cycles and ambiguous names', () => {
    const source = view(book(), 0);
    expect(() => validateGrid(manage(source, 'delete').layout)).toThrow();
    expect(() => change(source, (d) => paste(d, start, '=Summary!A1'))).toThrow();
    for (const name of ['summary', 'a/b', 'x'.repeat(32)])
      expect(() => manage(source, 'rename', name)).toThrow();
  });
});
