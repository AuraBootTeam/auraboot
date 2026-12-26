import { validateChart } from './chartVector';
import { validateFrames, inside } from './regions';
import { produce } from 'immer';
import type { CellGridReport, Cell, Content, Dataset, GridLayout, CellExpr } from '../report';
import { Coordinates, GridError, rectangle, type Point, address } from './coordinates';
import { parseFormula, mapRefs } from './language';

export function blank(title: string, dataset: Dataset): CellGridReport {
  return {
    $schema: 'auraboot://schemas/report/v2.1',
    version: '2.1.0',
    title,
    policy: {
      locale: 'zh-CN',
      timeZone: 'Asia/Shanghai',
      currency: 'CNY',
      rounding: 'halfUp',
      divisionByZero: 'null',
      snapshot: 'required',
      formats: ['pdf', 'html', 'xlsx', 'json'],
    },
    page: {
      paper: { kind: 'standard', size: 'A4' },
      orientation: 'landscape',
      marginMm: { left: 12, right: 12, top: 14, bottom: 14 },
      fit: 'width',
      maxDataRows: 0,
      keepGroup: true,
      keepTotal: true,
    },
    bands: {
      footer: { heightMm: 8, items: [{ kind: 'token', token: 'pageNumber', align: 'right' }] },
    },
    parameters: [],
    datasets: [dataset],
    measures: [],
    styles: [
      { id: 'title', fontPt: 16, bold: true, align: 'center', fill: '#203D68', color: '#FFFFFF' },
      {
        id: 'header',
        fontPt: 10,
        bold: true,
        fill: '#EAF1FF',
        color: '#274B7C',
        border: 'all',
        align: 'center',
      },
      { id: 'total', bold: true, fill: '#DBEAFE', color: '#16419A', border: 'top' },
    ],
    layout: {
      kind: 'cellGrid',
      dataset: dataset.id,
      rows: Array.from({ length: 16 }, (_, i) => ({ id: 'r' + (i + 1), heightMm: 9 })),
      columns: Array.from({ length: 10 }, (_, i) => ({ id: 'c' + (i + 1), widthMm: 28 })),
      cells: [],
      merges: [],
      repeatHeaderRows: 0,
      freeze: { rows: 0, columns: 0 },
    },
  };
}

export function uid() {
  return 'g' + crypto.randomUUID().replaceAll('-', '');
}
export type Selection = { start: Point; end: Point };
export function selection(p: Point): Selection {
  return { start: p, end: p };
}
export function* points({ start, end }: Selection) {
  const { top, bottom, left, right } = rectangle(start, end);
  if ((bottom - top + 1) * (right - left + 1) > 100000) throw new GridError('LIMIT');
  for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) yield { r, c };
}

export function mergeSlots(layout: GridLayout, index: Coordinates) {
  const covered = new Map<string, string>();
  let size = 0;
  for (const merge of layout.merges) {
    const start = index.point(merge.anchor);
    const end = { r: start.r + merge.rowSpan - 1, c: start.c + merge.columnSpan - 1 };
    size += merge.rowSpan * merge.columnSpan;
    if (size > 250000 || !index.contains(end)) throw new GridError('BOUNDS');
    for (const p of points({ start, end })) {
      const key = address(p);
      if (covered.has(key) || (index.get(p) && index.get(p)?.id !== merge.anchor))
        throw new GridError('OVERLAP', 0, key);
      covered.set(key, merge.anchor);
    }
  }
  return covered;
}

export function dependencies(
  expr: CellExpr,
  index: Coordinates,
  refs = new Set<string>(),
): Set<string> {
  switch (expr.kind) {
    case 'cell':
      refs.add(expr.cell);
      break;
    case 'array': {
      for (const arg of expr.op === 'filter'
        ? [expr.input, expr.include, expr.criterion, expr.fallback]
        : [expr.input]) {
        if (arg && arg.kind !== 'literal')
          dependencies(
            arg.kind === 'range' ? { kind: 'reduce', op: 'sum', over: arg } : arg,
            index,
            refs,
          );
      }
      break;
    }
    case 'lookup':
      for (const arg of expr.args) {
        if (arg.kind === 'range')
          for (const c of index.range(arg.start.cell, arg.end.cell)) refs.add(c.id);
        else if (arg.kind === 'literal') {
          if (arg.operand) refs.add(arg.operand.cell);
        } else if (arg.kind !== 'omitted') dependencies(arg, index, refs);
      }
      break;
    case 'reduce':
      if (expr.over.kind === 'cell') refs.add(expr.over.cell);
      else for (const c of index.range(expr.over.start.cell, expr.over.end.cell)) refs.add(c.id);
      break;
    case 'binary':
      dependencies(expr.left, index, refs);
      dependencies(expr.right, index, refs);
      break;
    case 'if':
      dependencies(expr.condition, index, refs);
      dependencies(expr.then, index, refs);
      dependencies(expr.else, index, refs);
      break;
    case 'round':
    case 'abs':
      dependencies(expr.value, index, refs);
      break;
  }
  return refs;
}

export function validateGrid(grid: GridLayout) {
  const idx = new Coordinates(grid);
  if (grid.printArea) {
    const a = grid.printArea;
    for (const id of [a.firstRow, a.lastRow])
      if (!grid.rows.some((r) => r.id === id)) throw new GridError('REF');
    for (const id of [a.firstColumn, a.lastColumn])
      if (!grid.columns.some((c) => c.id === id)) throw new GridError('REF');
  }
  mergeSlots(grid, idx);
  validateFrames(grid, idx);
  for (const field of grid.imprint?.fields ?? []) idx.point(field.cell);
  const active = new Set<string>(),
    done = new Set<string>();
  let budget = 250000;
  function visit(cell: Cell) {
    if (done.has(cell.id)) return;
    if (cell.chart) validateChart(idx, cell.chart);
    const owner = idx.owner(cell.id);
    const p = owner.point(cell.id);
    if (active.has(cell.id)) throw new GridError('CYCLE', 0, owner.name + '!' + address(p));
    if (active.size >= 255) throw new GridError('LIMIT');
    active.add(cell.id);
    for (const side of ['left', 'top'] as const) {
      const parent = cell.scope[side];
      if (parent.mode !== 'explicit') continue;
      const q = owner.point(parent.cell),
        kind = owner.get(q)!.content;
      const ok =
        side === 'left'
          ? q.r === p.r && q.c < p.c && kind.kind === 'dimension' && kind.expand === 'down'
          : q.c === p.c &&
            q.r < p.r &&
            ((kind.kind === 'dimension' && kind.expand === 'right') || kind.kind === 'axisMember');
      if (!ok) throw new GridError('PARENT', 0, address(p));
      visit(owner.get(q)!);
    }
    for (const rule of cell.rules ?? [])
      if (rule.expr)
        for (const id of dependencies(rule.expr, idx)) {
          if (--budget < 0) throw new GridError('LIMIT');
          idx.owner(id);
        }
    const content = cell.content;
    if (content.kind === 'formula' || content.kind === 'window') {
      const refs = content.kind === 'window' ? [content.input] : dependencies(content.expr, idx);
      for (const id of refs) {
        if (--budget < 0) throw new GridError('LIMIT');
        visit(idx.byId(id));
      }
    }
    active.delete(cell.id);
    done.add(cell.id);
  }
  for (const c of grid.cells) visit(c);
  for (const tab of grid.tabs ?? []) {
    const sheet = new Coordinates(tab.layout);
    mergeSlots(tab.layout, sheet);
    validateFrames(tab.layout, sheet);
    for (const c of tab.layout.cells) visit(c);
  }
  for (const b of grid.analytics?.bands ?? []) {
    idx.point(b.anchor);
    const first = grid.rows.findIndex((r) => r.id === b.firstRow),
      last = grid.rows.findIndex((r) => r.id === b.lastRow);
    if (first < 0 || last < first) throw new GridError('BAND');
  }
}

export type Edit = (doc: CellGridReport) => void;
export function change(doc: CellGridReport, edit: Edit) {
  const next = produce(doc, (draft) => {
    edit(draft);
  });
  if (doc !== next) validateGrid(next.layout);
  return next;
}

export function write(grid: GridLayout, p: Point, content: Content, index = new Coordinates(grid)) {
  if (!index.contains(p)) throw new GridError('BOUNDS');
  const old = index.get(p);
  if (old) {
    old.content = content;
    return old;
  }
  const cell: Cell = {
    id: uid(),
    row: grid.rows[p.r].id,
    column: grid.columns[p.c].id,
    content,
    scope: { left: { mode: 'auto' }, top: { mode: 'auto' } },
  };
  grid.cells.push(cell);
  return cell;
}

export function parseInput(input: string, idx: Coordinates): Content {
  if (input.startsWith('=')) return { kind: 'formula', expr: parseFormula(input, idx).expr };
  if (/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(input)) {
    if (input.length > 48 || input.replace(/[-.]/g, '').replace(/^0+/, '').length > 38)
      throw new GridError('NUMBER');
    return { kind: 'number', value: input };
  }
  const text = input.startsWith("'") ? input.slice(1) : input;
  if (!text || text.length > 4000) throw new GridError('TEXT');
  return { kind: 'text', text };
}

export function paste(doc: CellGridReport, start: Point, text: string) {
  const grid = doc.layout,
    idx = new Coordinates(grid);
  if (text.length > 2000000) throw new GridError('LIMIT');
  const input = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n$/, '')
    .split('\n')
    .map((row) => row.split('\t'));
  const deleted = new Set<string>();
  const formulas: { cell: Cell; source: string }[] = [];
  let count = 0;
  for (const [y, row] of input.entries())
    for (const [x, source] of row.entries()) {
      const p = { r: start.r + y, c: start.c + x };
      if (!idx.contains(p) || ++count > 100000) throw new GridError('BOUNDS');
      if (!source) {
        const old = idx.get(p);
        if (old) deleted.add(old.id);
      } else if (source.startsWith('=')) {
        const cell = write(grid, p, { kind: 'number', value: '0' }, idx);
        formulas.push({ cell, source });
      } else write(grid, p, parseInput(source, idx), idx);
    }
  grid.cells = grid.cells.filter((c) => !deleted.has(c.id));
  const next = new Coordinates(grid);
  for (const { cell, source } of formulas) cell.content = parseInput(source, next);
}

export function clear(grid: GridLayout, s: Selection) {
  const { left, right, top, bottom } = rectangle(s.start, s.end);
  const idx = new Coordinates(grid);
  grid.cells = grid.cells.filter((cell) => {
    const { r, c } = idx.point(cell.id);
    return r < top || r > bottom || c < left || c > right;
  });
}

export function merge(grid: GridLayout, s: Selection) {
  const { left, top, right, bottom } = rectangle(s.start, s.end);
  const idx = new Coordinates(grid);
  const anchor = idx.get({ r: top, c: left });
  if (!anchor || (left === right && top === bottom)) throw new GridError('ANCHOR');
  grid.merges.push({ anchor: anchor.id, rowSpan: bottom - top + 1, columnSpan: right - left + 1 });
}

export function fill(grid: GridLayout, s: Selection, source: Selection = selection(s.start)) {
  const idx = new Coordinates(grid);
  const a = rectangle(source.start, source.end);
  const wrap = (v: number, min: number, max: number) =>
    min + ((((v - min) % (max - min + 1)) + max - min + 1) % (max - min + 1));
  const targets = [];
  for (const p of points(s)) {
    if (inside(a, p)) continue;
    const from = { r: wrap(p.r, a.top, a.bottom), c: wrap(p.c, a.left, a.right) };
    const template = idx.get(from);
    if (!template) throw new GridError('EMPTY');
    const target = write(grid, p, template.content, idx);
    const { row, column, id } = target;
    delete target.style;
    delete target.format;
    delete target.rules;
    delete target.drill;
    Object.assign(target, { ...template, row, column, id });
    targets.push({ target, p, template, from });
  }
  const next = new Coordinates(grid);
  for (const { target, p, template, from } of targets) {
    const delta = { r: p.r - from.r, c: p.c - from.c };
    if (template.rules)
      target.rules = template.rules.map((rule) =>
        rule.expr
          ? { ...rule, expr: mapRefs(rule.expr, (ref) => next.shift(ref, delta)) }
          : { ...rule },
      );
    if (template.content.kind === 'formula') {
      target.content = {
        kind: 'formula',
        expr: mapRefs(template.content.expr, (ref) => next.shift(ref, delta)),
      };
    }
    const scope = { ...template.scope };
    for (const side of ['left', 'top'] as const) {
      const parent = scope[side];
      if (parent.mode !== 'explicit') continue;
      const q = idx.point(parent.cell);
      const match = next.get(
        side === 'left' ? { ...q, r: q.r + delta.r } : { ...q, c: q.c + delta.c },
      );
      if (!match) throw new GridError('PARENT');
      scope[side] = { mode: 'explicit', cell: match.id };
    }
    target.scope = scope;
  }
}

export function track(grid: GridLayout, axis: 'rows' | 'columns', at: number, remove = false) {
  const rows = axis === 'rows',
    list = grid[axis];
  if (
    at < 0 ||
    at > list.length ||
    (remove ? at === list.length || list.length === 1 : list.length >= (rows ? 10000 : 1024))
  )
    throw new GridError('BOUNDS');
  const idx = new Coordinates(grid);
  for (const merge of grid.merges) {
    const anchor = idx.point(merge.anchor);
    const first = rows ? anchor.r : anchor.c;
    const span = rows ? 'rowSpan' : 'columnSpan';
    if (first < at && at < first + merge[span]) merge[span] += remove ? -1 : 1;
  }
  grid.merges = grid.merges.filter((m) => m.rowSpan * m.columnSpan > 1);
  if (remove) {
    const id = list[at].id;
    grid.cells = grid.cells.filter((c) => (rows ? c.row : c.column) !== id);
    list.splice(at, 1);
  } else if (rows) grid.rows.splice(at, 0, { id: uid(), heightMm: 9 });
  else grid.columns.splice(at, 0, { id: uid(), widthMm: 28 });
  if (grid.freeze[axis] > at) grid.freeze[axis] += remove ? -1 : 1;
  if (rows && grid.repeatHeaderRows > at) grid.repeatHeaderRows += remove ? -1 : 1;
}

export function setRowPagination(
  index: number,
  mode: 'breakAfter' | 'keepWithNext',
  enabled: boolean,
): Edit {
  return ({ layout }) => {
    const row = layout.rows[index];
    if (!enabled) {
      delete row[mode];
      return;
    }
    if (index < layout.repeatHeaderRows || index + 1 >= layout.rows.length) return;
    delete row.breakAfter;
    delete row.keepWithNext;
    row[mode] = true;
  };
}
