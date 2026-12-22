import { describe, it, expect } from 'vitest';
import { blank, change, paste } from './commands';
import { Coordinates } from './coordinates';
import { localTrial } from './localTrial';
import { manage } from './workbook';
import { formulaText, parseFormula } from './language';
const start = { r: 0, c: 0 };
const doc = blank('Sales', {
  id: 'actual',
  source: { kind: 'model', modelCode: 'order' },
  fields: [{ id: 'id', type: 'decimal', nullable: false, label: 'ID' }],
  grain: ['id'],
  filters: [],
  orderBy: [],
});
const sales = change(doc, (d) =>
  paste(d, start, 'East\t1\t325\nSouth\t2\t185\nEast\t3\t295\nNorth\t4\t510'),
);
const summary = manage(manage(sales, 'rename', 'Sales'), 'add', 'Summary');
function testBook(formula: string) {
  return change(summary, (d) => paste(d, start, '=' + formula));
}
function run(formula: string) {
  const b = testBook(formula),
    idx = new Coordinates(b.layout);
  return localTrial(b, idx).values.get(idx.get(start)!.id);
}
describe('dynamic arrays', () => {
  it.each([
    ['UNIQUE(Sales!A1:A4,FALSE,TRUE)', 'South'],
    ['SORT(Sales!A1:C4,3,-1)', 'North'],
    ['FILTER(Sales!A1:A4,Sales!C1:C4>600,"Empty")', 'Empty'],
    ['FILTER(Sales!A1:C1,Sales!B1:B1>0,"none")', 'East'],
  ])('%s', (f, v) => expect(run(f)).toEqual({ kind: 'text', value: v }));
  it('tracks dimensions and non-leading edits through spill references', () => {
    const b = change(testBook('SORT(FILTER(Sales!A1:C4,Sales!C1:C4>=295),3,-1)'), (d) =>
      paste(d, { r: 0, c: 3 }, '=SUM(A1#)\t=INDEX(A1#,2,3)'),
    );
    const idx = new Coordinates(b.layout),
      s = localTrial(b, idx);
    expect(s.spilled.get('C3')?.text).toBe('295');
    expect(s.values.get(idx.get({ r: 0, c: 4 })!.id)).toMatchObject({ value: '325' });
    expect(localTrial(b, idx, s).reused).toBe(3);
    const next = structuredClone(b);
    next.layout.cells = b.layout.cells;
    next.layout.tabs![0].layout.cells.find(
      (c) => c.content.kind === 'number' && c.content.value === '295',
    )!.content = { kind: 'number', value: '15' };
    const r = localTrial(next, new Coordinates(next.layout), s);
    expect(r.spilled.has('C3')).toBe(false);
    expect(r.values.get(idx.get({ r: 0, c: 3 })!.id)).toMatchObject({ value: '840' });
  });
  it('rejects collisions atomically', () => {
    const b = change(testBook('UNIQUE(Sales!A1:A4)'), (d) => paste(d, { r: 2, c: 0 }, 'X')),
      idx = new Coordinates(b.layout),
      s = localTrial(b, idx);
    expect(s.values.get(idx.get(start)!.id)).toMatchObject({ code: 'SPILL_BLOCKED' });
    expect(s.spilled.size).toBe(0);
  });
  it('round trips nested spill references', () => {
    const idx = new Coordinates(testBook('UNIQUE(Sales!A1:A4)').layout);
    const text = '=SORT(UNIQUE(A1#),1,-1)';
    expect(formulaText(parseFormula(text, idx).expr, idx)).toBe(text);
  });
  it.each([
    ['FILTER(Sales!A1:A4,Sales!C1:C3)', 'FILTER_SHAPE'],
    ['SORT(Sales!A1:A4,2)', 'SORT_INDEX'],
    ['UNIQUE(Sales!A1#)', 'SPILL_REF'],
  ])('diagnoses %s', (f, code) => expect(run(f)).toMatchObject({ code }));
});
