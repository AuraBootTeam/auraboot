import { frames, inside } from './regions';
import type { Cell, CellGridReport, Content, GridLayout, Parent, Scope } from '../report';
import { Coordinates, GridError, address, type Point } from './coordinates';
import { blank, uid, write } from './commands';
import { parseFormula } from './language';

export type Side = keyof Scope;
export function candidates(grid: GridLayout, idx: Coordinates, p: Point, side: Side) {
  const regions = frames(grid);
  const owner = regions.find((z) => inside(z, p));
  return grid.cells
    .filter(({ id, content: n }) => {
      const q = idx.point(id);
      if (owner !== regions.find((z) => inside(z, q))) return false;
      return side === 'left'
        ? p.r === q.r && q.c < p.c && n.kind === 'dimension' && n.expand === 'down'
        : p.c === q.c &&
            q.r < p.r &&
            (n.kind === 'axisMember' || (n.kind === 'dimension' && n.expand === 'right'));
    })
    .sort((a, b) =>
      side === 'left'
        ? idx.point(b.id).c - idx.point(a.id).c
        : idx.point(b.id).r - idx.point(a.id).r,
    );
}
export function lineage(grid: GridLayout, idx: Coordinates, cell: Cell, side: Side) {
  const path: Cell[] = [];
  let current: Cell | undefined = cell;
  while (current && path.length < 64) {
    const parent: Parent = current.scope[side];
    if (parent.mode === 'none') break;
    const eligible = candidates(grid, idx, idx.point(current.id), side);
    current = parent.mode === 'auto' ? eligible[0] : eligible.find((x) => x.id === parent.cell);
    if (current) path.unshift(current);
  }
  return path;
}
export function link(grid: GridLayout, point: Point, side: Side, parent: Parent) {
  const idx = new Coordinates(grid),
    cell = idx.get(point);
  if (
    !cell ||
    (parent.mode === 'explicit' &&
      !candidates(grid, idx, point, side).some((x) => x.id === parent.cell))
  )
    throw new GridError('PARENT');
  cell.scope[side] = parent;
  const keys = (axis: Side) =>
    [...lineage(grid, idx, cell, axis), cell].flatMap(({ content: n }) => {
      if (n.kind === 'dimension' && n.expand === (axis === 'left' ? 'down' : 'right'))
        return [n.field];
      if (n.kind === 'axisMember' && axis === 'top')
        return grid.analytics?.axes.filter((a) => a.id === n.axis).map((a) => a.field) ?? [];
      return [];
    });
  const all = [...keys('left'), ...keys('top')];
  if (new Set(all).size !== all.length) throw new GridError('AXIS');
}
export type Blueprint = {
  kind: 'matrix' | 'ledger' | 'variance';
  rows: string[];
  columns: string[];
  amount: string;
  target: string;
  op: 'sum' | 'avg' | 'max' | 'min' | 'count';
};
export function validBlueprint(doc: CellGridReport, b: Blueprint) {
  const master = doc.datasets.find((x) => x.id === doc.layout.dataset)!;
  const axes = [...b.rows, ...(b.kind === 'matrix' ? b.columns : [])];
  const amounts = [b.amount, ...(b.kind === 'variance' ? [b.target] : [])];
  const all = [...amounts, ...axes];
  return (
    b.rows.length > 0 &&
    b.rows.length <= 3 &&
    (b.kind !== 'matrix' || (b.columns.length > 0 && b.columns.length <= 3)) &&
    new Set(all).size === all.length &&
    all.every((id) => master.fields.some((f) => f.id === id)) &&
    amounts.every((id) =>
      master.fields.some((f) => f.id === id && ['integer', 'decimal'].includes(f.type)),
    )
  );
}
export function buildBlueprint(
  doc: CellGridReport,
  b: Blueprint,
  t: (zh: string, en: string) => string,
): Point {
  if (!validBlueprint(doc, b)) throw new GridError('AXIS');
  const master = doc.datasets.find((d) => d.id === doc.layout.dataset)!;
  const base = blank(doc.title, master);
  const label = (id: string) => master.fields.find((f) => f.id === id)!.label;
  const grid = base.layout;
  const matrix = b.kind === 'matrix',
    variance = b.kind === 'variance';
  const y = matrix ? b.columns.length + 1 : 2,
    x = b.rows.length;
  const last = x + (matrix ? 1 : variance ? 3 : 0);
  grid.rows = grid.rows.slice(0, y + 2);
  grid.columns = grid.columns.slice(0, last + 1);
  grid.columns.forEach((col) => (col.widthMm = 34));
  grid.rows[0].heightMm = 13;
  grid.repeatHeaderRows = y;
  grid.freeze = { rows: y, columns: x };
  doc.layout = grid;
  for (const style of base.styles)
    if (!doc.styles.some((s) => s.id === style.id)) doc.styles.push(style);
  const add = (r: number, c: number, content: Content, style?: string, left?: Cell, top?: Cell) => {
    const item = write(grid, { r, c }, content);
    if (style) item.style = style;
    item.scope = {
      left: left ? { mode: 'explicit', cell: left.id } : { mode: 'none' },
      top: top ? { mode: 'explicit', cell: top.id } : { mode: 'none' },
    };
    return item;
  };
  const text = (r: number, c: number, title: string, style = 'header') =>
    add(r, c, { kind: 'text', text: title }, style);
  const title = text(0, 0, doc.title, 'title');
  // Keep the merged title on fixed columns only. Dynamic tracks have variable physical widths.
  const titleSpan = matrix ? x : last + 1;
  if (titleSpan > 1) grid.merges.push({ anchor: title.id, rowSpan: 1, columnSpan: titleSpan });
  let left: Cell | undefined, top: Cell | undefined;
  b.rows.forEach((field, c) => {
    text(y - 1, c, label(field));
    left = add(y, c, { kind: 'dimension', field, expand: 'down', order: 'asc' }, undefined, left);
  });
  if (matrix) {
    b.columns.forEach((field, r) => {
      top = add(
        r + 1,
        x,
        { kind: 'dimension', field, expand: 'right', order: 'asc' },
        'header',
        undefined,
        top,
      );
    });
    text(y - 1, last, t('行合计', 'Row total'));
    text(0, x, label(b.amount));
  } else text(1, x, label(b.amount));
  const total = text(y + 1, 0, t('合计', 'Total'), 'total');
  if (x > 1) grid.merges.push({ anchor: total.id, rowSpan: 1, columnSpan: x });
  const amount = (field: string) => {
    const op = variance ? 'sum' : b.op;
    let m = doc.measures.find(
      (m) => m.dataset === master.id && m.kind === 'aggregate' && m.op === op && m.field === field,
    );
    if (!m) {
      m = {
        kind: 'aggregate',
        id: uid(),
        dataset: master.id,
        label: label(field) + ' · ' + op.toUpperCase(),
        field,
        op,
        format: { kind: 'number', scale: op === 'count' ? 0 : 2, grouping: true },
      };
      doc.measures.push(m);
    }
    return { kind: 'measure', measure: m.id } as const;
  };
  const actual = amount(b.amount);
  add(y, x, actual, undefined, left, top);
  add(y + 1, x, { ...actual }, 'total', undefined, top);
  if (matrix) {
    add(y, last, { ...actual }, 'total', left);
    add(y + 1, last, { ...actual }, 'total');
  }
  if (variance) {
    text(1, x + 1, label(b.target));
    text(1, x + 2, t('差额', 'Variance'));
    text(1, x + 3, t('达成率', 'Attainment'));
    for (const r of [y, y + 1]) {
      const parent = r === y ? left : undefined,
        style = r === y ? undefined : 'total';
      add(r, x + 1, amount(b.target), style, parent);
      const a = address({ r, c: x }),
        v = address({ r, c: x + 1 });
      const formula = (c: number, code: string) =>
        add(
          r,
          c,
          { kind: 'formula', expr: parseFormula(code, new Coordinates(grid)).expr },
          style,
          parent,
        );
      formula(x + 2, '=' + a + '-' + v);
      formula(x + 3, '=IF(' + v + '=0,0,' + a + '/' + v + ')').format = {
        kind: 'percent',
        scale: 1,
      };
    }
  }
  doc.page.orientation = matrix || variance ? 'landscape' : 'portrait';
  doc.page.fit = 'width';
  return { r: y, c: x };
}
export function cycleReference(source: string, at: number) {
  for (const match of source.matchAll(/(\$?)([A-Za-z]+)(\$?)(\d+)/g)) {
    const start = match.index;
    if (at < start || at > start + match[0].length) continue;
    const [, col, letters, row, num] = match;
    const ref = (!col ? '$' : '') + letters + (col === row ? '$' : '') + num;
    return {
      text: source.slice(0, start) + ref + source.slice(start + match[0].length),
      at: start + ref.length,
    };
  }
}
