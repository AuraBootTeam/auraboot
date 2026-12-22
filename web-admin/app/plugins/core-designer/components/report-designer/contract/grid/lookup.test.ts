import { describe, it, expect } from 'vitest';
import { blank, change, paste } from './commands';
import { Coordinates } from './coordinates';
import { localTrial } from './localTrial';
import { manage, view } from './workbook';
import { formulaText, parseFormula, mapRefs } from './language';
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
describe('advanced worksheet expressions', () => {
  it.each([
    ['XLOOKUP(2.5,Sales!B1:B4,Sales!C1:C4,,1,2)', '295'],
    ['XLOOKUP(3,Sales!B1:B4,Sales!C1:C4,,,2)', '295'],
    ['SUMIFS(Sales!C1:C4,Sales!C1:C4,">="&Sales!C1)', '835'],
  ])('handles optional parameters in %s', (f, value) =>
    expect(run(f)).toEqual({ kind: 'number', value }),
  );
  it.each([
    ['VLOOKUP("east",Sales!A1:C4,3,FALSE)', '325'],
    ['VLOOKUP(2.5,Sales!B1:C4,2,1)', '185'],
    ['XLOOKUP("East",Sales!A1:A4,Sales!C1:C4,0,0,-1)', '295'],
    ['XLOOKUP("E*",Sales!A1:A4,Sales!C1:C4,0,2)', '325'],
    ['XLOOKUP(2.5,Sales!B1:B4,Sales!C1:C4,0,1)', '295'],
    ['SUMIFS(Sales!C1:C4,Sales!A1:A4,"East",Sales!C1:C4,">=300")', '325'],
    ['SUMIFS(Sales!C1:C4,Sales!A1:A4,"<>East")', '695'],
    ['INDEX(Sales!A1:C4,MATCH("South",Sales!A1:A4,0),3)', '185'],
    ['INDEX(Sales!A1:C1,3)', '325'],
    ['MATCH(3.1,Sales!B1:B4,1)', '3'],
    ['XLOOKUP(1,Sales!B1:B4,Sales!C1:C4,1/0)', '325'],
  ])('calculates %s', (f, value) => expect(run(f)).toEqual({ kind: 'number', value }));
  it('keeps text case and quotes', () => {
    expect(run('XLOOKUP(9,Sales!B1:B4,Sales!A1:A4,"Missing ""ID""")')).toEqual({
      kind: 'text',
      value: 'Missing "ID"',
    });
    expect(run('INDEX(Sales!A1:A4,1)')).toEqual({ kind: 'text', value: 'East' });
  });
  it.each([
    ['INDEX(Sales!A1:A4,0)', 'INDEX_BOUNDS'],
    ['SUMIFS(Sales!C1:C4,Sales!B1:B3,1)', 'ARRAY_SHAPE'],
    ['MATCH(8,Sales!B1:B4,0)', 'NOT_FOUND'],
  ])('reports %s', (f, code) => expect(run(f)).toMatchObject({ kind: 'error', code }));
  it('preserves anchors through fill and rejects malformed argument lists', () => {
    const idx = new Coordinates(summary.layout),
      f = parseFormula('=SUMIFS(Sales!$C$1:C3,Sales!A1:A3,"East")', idx);
    expect(
      formulaText(
        mapRefs(f.expr, (r) => idx.shift(r, { r: 1, c: 0 })),
        idx,
      ),
    ).toBe("=SUMIFS('Sales'!$C$1:C4,'Sales'!A2:A4,\"East\")");
    expect(() => parseFormula('=SUMIFS(Sales!C1:C4,Sales!B1:B4)', idx)).toThrow();
  });
  it('invalidates text keys even when numeric return values are unchanged', () => {
    const book = testBook('XLOOKUP("East",Sales!A1:A4,Sales!C1:C4)');
    const idx = new Coordinates(book.layout),
      base = localTrial(book, idx);
    const changed = view(
      change(view(book, 0), (d) => paste(d, start, 'Other')),
      1,
    );
    const hot = localTrial(changed, new Coordinates(changed.layout), base);
    expect(hot.evaluated).toBe(1);
    expect(hot.values.get(idx.get(start)!.id)).toEqual({ kind: 'number', value: '295' });
  });
});
