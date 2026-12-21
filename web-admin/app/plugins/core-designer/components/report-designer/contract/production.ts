import type { CellGridReport, Column } from './report';
import { address, Coordinates, GridError, rectangle } from './grid/coordinates';
import { mergeSlots, points, write, type Selection } from './grid/commands';

export type Heading = Pick<Column, 'label' | 'headings' | 'widthMm'>;
export function headerCells(columns: Heading[]) {
  const depth = 1 + Math.max(0, ...columns.map((c) => c.headings?.length ?? 0));
  const cells = [];
  for (let r = 0; r < depth; r++) {
    for (let c = 0; c < columns.length; ) {
      const col = columns[c],
        path = col.headings ?? [];
      if (r === path.length) cells.push({ r, c, rows: depth - r, cols: 1, label: col.label });
      let end = c + 1;
      if (r < path.length) {
        const prefix = path.slice(0, r + 1);
        while (end < columns.length && prefix.every((x, i) => columns[end].headings?.[i] === x))
          end++;
        cells.push({ r, c, rows: 1, cols: end - c, label: path[r] });
      }
      c = end;
    }
  }
  return { cells, depth };
}
export function validMm(v: number) {
  return Number.isFinite(v) && v >= 1 && v <= 500;
}
export function applyHeader(doc: CellGridReport, area: Selection, columns: Heading[]) {
  const grid = doc.layout;
  const { left, top, right } = rectangle(area.start, area.end);
  const { depth, cells } = headerCells(columns);
  if (top !== 0 || columns.length !== right - left + 1 || depth >= grid.rows.length)
    throw new GridError('BOUNDS');
  const idx = new Coordinates(grid),
    slots = mergeSlots(grid, idx);
  for (const p of points({ start: { r: 0, c: left }, end: { r: depth - 1, c: right } })) {
    if (idx.get(p) || slots.has(address(p))) throw new GridError('OVERLAP', 0, address(p));
  }
  for (const { r, c, rows, cols, label } of cells) {
    const target = write(grid, { r, c: left + c }, { kind: 'text', text: label }, idx);
    if (doc.styles.some((s) => s.id === 'header')) target.style = 'header';
    if (rows > 1 || cols > 1)
      grid.merges.push({ anchor: target.id, rowSpan: rows, columnSpan: cols });
  }
  columns.forEach(({ widthMm }, i) => {
    if (widthMm !== undefined) grid.columns[left + i].widthMm = widthMm;
  });
  grid.repeatHeaderRows = Math.max(grid.repeatHeaderRows, depth);
  for (const row of grid.rows.slice(0, grid.repeatHeaderRows)) {
    delete row.breakAfter;
    delete row.keepWithNext;
  }
}

export function sizeTracks(
  doc: CellGridReport,
  areas: Selection[],
  width?: number,
  height?: number,
) {
  for (const a of areas) {
    const { left, right, top, bottom } = rectangle(a.start, a.end);
    if (width !== undefined) {
      if (!validMm(width)) throw new GridError('BOUNDS');
      for (let c = left; c <= right; c++) doc.layout.columns[c].widthMm = width;
    }
    if (height !== undefined) {
      if (!validMm(height)) throw new GridError('BOUNDS');
      for (let r = top; r <= bottom; r++) doc.layout.rows[r].heightMm = height;
    }
  }
}
