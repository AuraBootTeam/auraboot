import type { Cell, CellGridReport, RepeatBand, WindowOperation, GridAnalytics } from '../report';
import { Coordinates, GridError, type Point } from './coordinates';
import { isolateCalendar } from './workbook';
import { uid, write } from './commands';

function analytics(doc: CellGridReport): GridAnalytics {
  return (doc.layout.analytics ??= { axes: [], bands: [], relations: [] });
}

function enclosing(doc: CellGridReport, r: number) {
  const rows = doc.layout.rows;
  const position = (id: string) => rows.findIndex((gridRow) => gridRow.id === id);
  return (doc.layout.analytics?.bands ?? [])
    .filter((b) => position(b.firstRow) <= r && position(b.lastRow) >= r)
    .sort((a, b) => position(a.firstRow) - position(b.firstRow));
}

export function repeatBand(doc: CellGridReport, p: Point, last: number) {
  const a = analytics(doc),
    grid = doc.layout;
  const idx = new Coordinates(grid);
  const cell = idx.get(p);
  if (!cell || cell.content.kind !== 'dimension' || last < p.r || last >= grid.rows.length)
    throw new GridError('BAND');
  const master = doc.datasets.find((d) => d.id === grid.dataset)!;
  const field = cell.content.field;
  if (master.fields.find((f) => f.id === field)?.nullable) throw new GridError('NULL_KEY');
  const b: RepeatBand = {
    id: uid(),
    firstRow: grid.rows[p.r].id,
    lastRow: grid.rows[last].id,
    anchor: cell.id,
    empty: 'omit',
    keepTogether: true,
  };
  a.bands.push(b);
  const pos = (id: string) => grid.rows.findIndex((gridRow) => gridRow.id === id);
  a.bands.sort((a, b) => pos(a.firstRow) - pos(b.firstRow));
  const stack: RepeatBand[] = [];
  for (const item of a.bands) {
    while (stack.length && pos(stack.at(-1)!.lastRow) < pos(item.firstRow)) stack.pop();
    const parent = stack.at(-1);
    if (parent) {
      if (parent.firstRow === item.firstRow || pos(parent.lastRow) <= pos(item.lastRow))
        throw new GridError('BAND');
      item.parentBand = parent.id;
    } else delete item.parentBand;
    stack.push(item);
  }
  cell.content = { kind: 'bandMember', field };
  cell.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
}

export function releaseBand(doc: CellGridReport, cell: Cell) {
  const a = analytics(doc);
  const b = a.bands.find((x) => x.anchor === cell.id);
  if (
    !b ||
    b.relation ||
    a.bands.some((x) => x.parentBand === b.id) ||
    cell.content.kind !== 'bandMember'
  )
    throw new GridError('BAND');
  const current = doc.layout.cells.find((c) => c.id === cell.id)!;
  current.content = {
    kind: 'dimension',
    field: cell.content.field,
    expand: 'down',
    order: 'source',
  };
  a.bands = a.bands.filter((x) => x !== b);
}

export function calendarAxis(
  doc: CellGridReport,
  p: Point,
  start: string,
  end: string,
  quarter: boolean,
  label: string,
) {
  const grid = doc.layout,
    idx = new Coordinates(grid),
    cell = idx.get(p);
  if (!cell || cell.content.kind !== 'dimension' || !start || !end || start > end)
    throw new GridError('PERIOD');
  if (grid.tabs?.some((tab) => tab.layout.dataset === grid.dataset)) {
    const { tabs, ...local } = grid;
    isolateCalendar(doc, local, grid.sheet!.name);
    doc.layout = { ...local, tabs };
    return calendarAxis(doc, p, start, end, quarter, grid.sheet!.name + ' · ' + label);
  }
  const column = p.c,
    field = cell.content.field;
  const data = doc.datasets.find((d) => d.id === grid.dataset)!;
  if (data.fields.find((f) => f.id === field)?.type !== 'date') throw new GridError('PERIOD');
  const a = analytics(doc);
  if (a.axes.some((x) => x.field === field)) throw new GridError('PERIOD');
  const period = uid(),
    axis = uid();
  doc.parameters.push({
    id: period,
    label,
    kind: 'dateRange',
    input: 'user',
    required: true,
    default: { start, end },
  });
  data.filters.push({
    field,
    operator: 'between',
    value: { kind: 'param', param: period },
    missing: 'reject',
  });
  a.axes.push({
    id: axis,
    field,
    period,
    levels: quarter ? ['quarter', 'month'] : ['month'],
    domain: 'calendar',
    direction: 'asc',
  });
  cell.content = { kind: 'axisMember', axis, level: 'month' };
  cell.scope = { top: { mode: 'none' }, left: { mode: 'none' } };
  if (quarter) {
    const above = { r: p.r - 1, c: column };
    if (above.r < 0 || idx.get(above)) throw new GridError('OVERLAP');
    const parent = write(grid, above, { kind: 'axisMember', axis, level: 'quarter' });
    parent.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
    cell.scope.top = { mode: 'explicit', cell: parent.id };
  }
}

export function windowInputs(doc: CellGridReport, p: Point, idx: Coordinates) {
  const grid = doc.layout;
  const path = enclosing(doc, p.r);
  if (!path.length || path.some((x) => x.relation)) return [];
  return grid.cells.flatMap((cell) => {
    const n = cell.content;
    if (n.kind !== 'measure' || idx.point(cell.id).r !== p.r) return [];
    const m = doc.measures.find((x) => x.id === n.measure);
    if (!m || !(m.kind === 'metric' || (m.kind === 'aggregate' && m.op === 'sum'))) return [];
    const top = cell.scope.top;
    const head =
      top.mode === 'explicit'
        ? idx.get(idx.point(top.cell))
        : grid.cells.find(
            (c) =>
              c.content.kind === 'axisMember' &&
              c.content.level === 'month' &&
              cell.column === c.column &&
              idx.point(c.id).r < p.r,
          );
    if (
      head?.content.kind !== 'axisMember' ||
      head.content.level !== 'month' ||
      top.mode === 'none'
    )
      return [];
    const axisId = head.content.axis;
    const axis = grid.analytics?.axes.find((a) => a.id === axisId);
    if (!axis) return [];
    return [{ id: cell.id, axis, head: head.id, label: m.label }];
  });
}

export function addWindow(
  doc: CellGridReport,
  p: Point,
  input: string,
  operation: WindowOperation,
) {
  const grid = doc.layout,
    idx = new Coordinates(grid);
  const binding = windowInputs(doc, p, idx).find((x) => x.id === input);
  if (!binding || idx.get(p)?.id === input) throw new GridError('WINDOW');
  const keys = enclosing(doc, p.r).map((b) => {
    const member = idx.get(idx.point(b.anchor))?.content;
    if (member?.kind !== 'bandMember') throw new GridError('BAND');
    return member.field;
  });
  const source = idx.get(idx.point(input))!;
  source.scope.top = { mode: 'explicit', cell: binding.head };
  const rank = operation.op === 'rank';
  if (rank) keys[keys.length - 1] = binding.axis.field;
  const target = write(grid, p, {
    kind: 'window',
    axis: binding.axis.id,
    input,
    operation,
    partitionBy: keys,
    orderBy: rank ? input : binding.axis.field,
    at: 'lastPeriod',
  });
  target.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
  target.format =
    operation.op === 'growth'
      ? { kind: 'percent', scale: 2 }
      : { kind: 'number', scale: rank ? 0 : 2 };
}
