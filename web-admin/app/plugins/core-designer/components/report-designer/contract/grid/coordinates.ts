import type { Cell, CellRef, GridLayout } from '../report';

export type Point = { r: number; c: number };
export function columnName(c: number) {
  let result = '';
  for (let i = c + 1; i > 0; i = Math.floor((i - 1) / 26))
    result = String.fromCharCode(65 + ((i - 1) % 26)) + result;
  return result;
}

export function address(p: Point, ref?: CellRef) {
  return (
    (ref?.columnMode === 'absolute' ? '$' : '') +
    columnName(p.c) +
    (ref?.rowMode === 'absolute' ? '$' : '') +
    (p.r + 1)
  );
}

export class GridError extends Error {
  constructor(
    readonly code: string,
    readonly at = 0,
    readonly token = '',
  ) {
    super(code);
  }
}

export function rectangle(a: Point, b: Point) {
  return {
    top: Math.min(a.r, b.r),
    bottom: Math.max(a.r, b.r),
    left: Math.min(a.c, b.c),
    right: Math.max(a.c, b.c),
  };
}

export class Coordinates {
  private readonly positions = new Map<string, Point>();
  private readonly entries = new Map<number, Cell>();
  private readonly width: number;
  private readonly height: number;

  constructor(grid: GridLayout) {
    this.width = grid.columns.length;
    this.height = grid.rows.length;
    const rows = new Map(grid.rows.map((t, i) => [t.id, i]));
    const columns = new Map(grid.columns.map((t, i) => [t.id, i]));
    for (const cell of grid.cells) {
      const r = rows.get(cell.row),
        c = columns.get(cell.column);
      if (r === undefined || c === undefined || this.positions.has(cell.id) || this.get({ r, c }))
        throw new GridError('SLOT');
      this.positions.set(cell.id, { r, c });
      this.entries.set(r * this.width + c, cell);
    }
  }

  point(id: string) {
    const p = this.positions.get(id);
    if (!p) throw new GridError('REF', 0, id);
    return p;
  }
  contains({ r, c }: Point) {
    return r >= 0 && r < this.height && c >= 0 && c < this.width;
  }
  get(p: Point) {
    return this.contains(p) ? this.entries.get(p.r * this.width + p.c) : undefined;
  }
  ref(token: string, at: number): CellRef {
    const parts = /^(\$?)([A-Z]{1,3})(\$?)([1-9][0-9]{0,4})$/.exec(token);
    if (!parts) throw new GridError('ADDRESS', at, token);
    const c = [...parts[2]].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;
    const p = { r: Number(parts[4]) - 1, c };
    const target = this.get(p);
    if (!target) throw new GridError(this.contains(p) ? 'EMPTY' : 'BOUNDS', at, token);
    return {
      kind: 'cell',
      cell: target.id,
      rowMode: parts[3] ? 'absolute' : 'relative',
      columnMode: parts[1] ? 'absolute' : 'relative',
    };
  }
  display(ref: CellRef) {
    return address(this.point(ref.cell), ref);
  }
  shift(ref: CellRef, by: Point): CellRef {
    const { r, c } = this.point(ref.cell);
    const target = {
      r: r + (ref.rowMode === 'relative' ? by.r : 0),
      c: c + (ref.columnMode === 'relative' ? by.c : 0),
    };
    const cell = this.get(target);
    if (!cell) throw new GridError(this.contains(target) ? 'EMPTY' : 'BOUNDS', 0, address(target));
    return { ...ref, cell: cell.id };
  }
  range(first: string, last: string) {
    const { top, bottom, left, right } = rectangle(this.point(first), this.point(last));
    const out: Cell[] = [];
    if ((bottom - top + 1) * (right - left + 1) > 250000) throw new GridError('RANGE_LIMIT');
    for (let r = top; r <= bottom; r++)
      for (let c = left; c <= right; c++) {
        const cell = this.get({ r, c });
        if (cell) out.push(cell);
      }
    return out;
  }
}
