import { describe, expect, it } from 'vitest';
import { blank, change, paste } from './grid/commands';
import { applyHeader, headerCells, sizeTracks } from './production';
import { defineRegion } from './grid/regions';
const sheet = () =>
  blank('Sales', {
    id: 'sales',
    source: { kind: 'model', modelCode: 'sales' },
    grain: ['name'],
    fields: [{ id: 'name', type: 'string', label: 'Name', nullable: false }],
    filters: [],
    orderBy: [],
  });
const area = { start: { r: 0, c: 0 }, end: { r: 0, c: 2 } };
const columns = [
  { label: 'Ref', widthMm: 34 },
  { label: 'Region', headings: ['Sales'] },
  { label: 'Total', headings: ['Sales', 'Net'] },
];
describe('print layout', () => {
  it('merges contiguous siblings without crossing their parent', () => {
    const { cells, depth } = headerCells([
      ...columns,
      { label: 'Other', headings: ['Audit', 'Net'] },
    ]);
    expect(depth).toBe(3);
    expect(cells.filter((c) => c.label === 'Net')).toHaveLength(2);
    expect(cells.find((c) => c.label === 'Sales')?.cols).toBe(2);
    expect(cells.find((c) => c.label === 'Region')?.rows).toBe(2);
  });
  it('creates a single reversible grouped header with repeating rows', () => {
    const original = sheet();
    const d = change(original, (d) => applyHeader(d, area, columns));
    expect(d.layout.repeatHeaderRows).toBe(3);
    expect(d.layout.merges.map((m) => [m.rowSpan, m.columnSpan])).toEqual([
      [3, 1],
      [1, 2],
      [2, 1],
    ]);
    expect(original.layout.cells).toHaveLength(0);
    expect(d.layout.columns[0].widthMm).toBe(34);
    expect(() => change(d, (d) => applyHeader(d, area, columns))).toThrow('OVERLAP');
  });
  it('protects existing values and sizes multiple ranges atomically', () => {
    const d = sheet();
    paste(d, { r: 2, c: 2 }, '=3+4');
    expect(() => change(d, (d) => applyHeader(d, area, columns))).toThrow('OVERLAP');
    const sized = change(d, (d) =>
      sizeTracks(d, [area, { start: { r: 2, c: 4 }, end: { r: 4, c: 4 } }], 24.5, 12.5),
    );
    expect(sized.layout.columns.slice(0, 5).map((c) => c.widthMm)).toEqual([
      24.5, 24.5, 24.5, 28, 24.5,
    ]);
    expect(sized.layout.rows.slice(0, 5).map((r) => r.heightMm)).toEqual([
      12.5, 9, 12.5, 12.5, 12.5,
    ]);
    expect(() => change(d, (d) => sizeTracks(d, [area], 40, 0))).toThrow('BOUNDS');
    expect(d.layout.columns[0].widthMm).toBe(28);
  });
  it('allows aligned lanes of different widths but rejects partial bands', () => {
    const d = sheet();
    paste(d, { r: 1, c: 0 }, 'Sales\tNet\tDept');
    const set = (end: number) =>
      change(d, (d) => {
        defineRegion(d.layout, { left: 0, right: 1, top: 1, bottom: 2 }, 2, 'across', 'sales');
        defineRegion(d.layout, { left: 2, right: 3, top: 1, bottom: end }, 3, 'down', 'dept');
      });
    expect(set(2).layout.regions).toHaveLength(2);
    expect(() => set(3)).toThrow('REGION');
  });
});

it('limits lane headers to the repeating band and disallows merges across a lane edge', () => {
  const d = sheet();
  const zone = { left: 0, right: 1, top: 3, bottom: 4 };
  expect(() => change(d, (x) => defineRegion(x.layout, zone, 2, 'down', 'zone', 1))).toThrow(
    'REGION',
  );
  const grouped = change(d, (x) => applyHeader(x, area, columns));
  expect(() => change(grouped, (x) => defineRegion(x.layout, zone, 2, 'down', 'zone', 3))).toThrow(
    'REGION',
  );
  expect(
    change(grouped, (x) => defineRegion(x.layout, { ...zone, right: 2 }, 2, 'down', 'zone', 3))
      .layout.regions?.[0].laneHeaderRows,
  ).toBe(3);
});
