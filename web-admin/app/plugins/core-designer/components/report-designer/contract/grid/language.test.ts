import { describe, expect, it } from 'vitest';
import type { GridLayout } from '../report';
import { Coordinates, GridError, address } from './coordinates';
import { parseFormula, formulaText, mapRefs } from './language';

function fixture(): GridLayout {
  const rows = ['r1', 'r2', 'r3'].map((id) => ({ id, heightMm: 8 }));
  const columns = ['a', 'b', 'c'].map((id) => ({ id, widthMm: 20 }));
  return {
    kind: 'cellGrid',
    rows,
    columns,
    merges: [],
    dataset: 'sales',
    repeatHeaderRows: 0,
    freeze: { rows: 0, columns: 0 },
    cells: rows.flatMap((row) =>
      columns.map((column) => ({
        id: column.id + row.id,
        column: column.id,
        row: row.id,
        content: { kind: 'number' as const, value: '10' },
        scope: { left: { mode: 'none' as const }, top: { mode: 'none' as const } },
      })),
    ),
  };
}

describe('formula authoring', () => {
  const grid = new Coordinates(fixture());
  it.each([
    '=1+2*3',
    '=(1+2)*3',
    '=1-(2-3)',
    '=1/(2*3)',
    '=ROUND(IF(A1<>0,ABS(B2/A1),0),2)',
    '=COUNT(A1)+MIN(A2:B2)+MAX(B2)+AVG(B1:B3)',
  ])('round trips %s', (input) => {
    const result = parseFormula(input, grid);
    expect(formulaText(result.expr, grid)).toBe(input);
  });
  it('binds stable IDs, preserves source spans and updates addresses after insertion', () => {
    const result = parseFormula('= $a$1 + Sum(B2:$C3)', grid);
    expect(result.references).toEqual([
      { at: 2, length: 4, id: 'ar1' },
      { at: 13, length: 2, id: 'br2' },
      { at: 16, length: 3, id: 'cr3' },
    ]);
    const layout = fixture();
    layout.rows.unshift({ id: 'title', heightMm: 12 });
    expect(formulaText(result.expr, new Coordinates(layout))).toBe('=$A$2+SUM(B3:$C4)');
  });
  it('translates mixed anchors on fill and fails out of bounds', () => {
    const { expr } = parseFormula('=A1+$B1+A$2+$C$3+sum(A1:B2)', grid);
    const move = (c: number) => mapRefs(expr, (ref) => grid.shift(ref, { r: 1, c }));
    expect(formulaText(move(1), grid)).toBe('=B2+$B2+B$2+$C$3+SUM(B2:C3)');
    expect(() => move(-1)).toThrow('BOUNDS');
    expect(formulaText(expr, grid)).toBe('=A1+$B1+A$2+$C$3+SUM(A1:B2)');
  });
  it('keeps row-major order and skips empty positions', () => {
    const layout = fixture();
    layout.cells.splice(4, 1);
    layout.cells.reverse();
    const index = new Coordinates(layout);
    expect(index.range('cr3', 'ar1').map((c) => c.id)).toEqual([
      'ar1',
      'br1',
      'cr1',
      'ar2',
      'cr2',
      'ar3',
      'br3',
      'cr3',
    ]);
    expect(() => parseFormula('=B2', index)).toThrow('EMPTY');
    expect(address({ c: 1023, r: 9999 })).toBe('AMJ10000');
  });
  it('resolves metric aliases only inside the metric domain', () => {
    const result = parseFormula('=@actual-@COST', ['Actual', 'cost']);
    expect(formulaText(result.expr, grid)).toBe('=@Actual-@cost');
    expect(() => parseFormula('=@x', ['X', 'x'])).toThrow('METRIC');
    expect(() => parseFormula('=A1', [])).toThrow('METRIC_ONLY');
    expect(() => parseFormula('=@actual', grid)).toThrow('CELL_ONLY');
  });
  it.each([
    ['=A1 + FOO(2)', 'FUNCTION', 6],
    ['=1.5e2', 'SYNTAX', 4],
    ['=00', 'NUMBER', 1],
    ['=C4', 'BOUNDS', 1],
    ['=IF(A1,1,0)', 'TYPE', 1],
    ['=ROUND(1,13)', 'SCALE', 9],
    ['=1<2<3', 'TYPE', 4],
    ['=A1.foo', 'SYNTAX', 3],
    ['=SUM(A1:)', 'ADDRESS', 8],
    ['=1+', 'SYNTAX', 3],
  ] as const)('locates %s', (input, code, at) => {
    let thrown: unknown;
    try {
      parseFormula(input, grid);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(GridError);
    expect(thrown).toMatchObject({ code, at });
  });
  it('bounds nesting and instruction depth before persistence', () => {
    expect(() => parseFormula('=' + '('.repeat(100) + '1' + ')'.repeat(100), grid)).toThrow(
      'LIMIT',
    );
    expect(() => parseFormula('=1' + '+1'.repeat(49), grid)).toThrow('LIMIT');
  });
});
