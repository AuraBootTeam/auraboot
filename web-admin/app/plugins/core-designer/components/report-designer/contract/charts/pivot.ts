import Decimal from 'decimal.js';
import type { Chart, Key, Leaf } from './model';
const D = Decimal.clone({ precision: 48 });
type Aggregate = Chart['spec']['aggregate'];
export type View = {
  source: string;
  rows: number[];
  columns: number[];
  op: Aggregate;
  filters: { dim: number; key: Key }[];
};
export function defaults(chart: Chart): View {
  return {
    source: chart.spec.id,
    rows: [0],
    columns: chart.spec.levels.length > 1 ? [1] : [],
    op: chart.spec.aggregate,
    filters: [],
  };
}
export function ops(chart: Chart): Aggregate[] {
  const op = chart.spec.aggregate;
  return op === 'sum' || op === 'avg'
    ? ['sum', 'avg', 'count']
    : op === 'count'
      ? ['count']
      : [op, 'count'];
}
export function accepts(chart: Chart, v: View) {
  const dim = (i: number) => Number.isInteger(i) && i >= 0 && i < chart.spec.levels.length;
  if (
    !v ||
    chart.spec.id !== v.source ||
    !ops(chart).includes(v.op) ||
    !Array.isArray(v.rows) ||
    !Array.isArray(v.columns) ||
    !Array.isArray(v.filters)
  )
    return false;
  const ids = v.rows.concat(v.columns);
  return (
    ids.every(dim) &&
    new Set(ids).size === ids.length &&
    v.filters.length <= chart.spec.levels.length &&
    v.filters.every((f) => f && dim(f.dim) && (f.key === null || typeof f.key === 'string'))
  );
}
export function place(view: View, index: number, slot: 'rows' | 'columns' | 'remove') {
  const next = {
    ...view,
    rows: view.rows.filter((i) => i !== index),
    columns: view.columns.filter((i) => i !== index),
  };
  if (slot !== 'remove') next[slot].push(index);
  return next;
}
export function restrict(view: View, indices: number[], keys: Key[]) {
  const next = { ...view, filters: view.filters.filter((f) => !indices.includes(f.dim)) };
  indices.forEach((dim, i) => next.filters.push({ dim, key: keys[i] }));
  return next;
}
type Total = { count: number; amount?: Decimal };
function collect(prev: Total | undefined, leaf: Leaf, op: Aggregate) {
  const total = prev ?? { count: 0 };
  total.count += leaf.count;
  if (leaf.value !== null && op !== 'count') {
    const v = new D(leaf.value);
    total.amount =
      total.amount === undefined
        ? v
        : op === 'min'
          ? D.min(total.amount, v)
          : op === 'max'
            ? D.max(total.amount, v)
            : total.amount.plus(v);
  }
  return total;
}
function number(a: Total | undefined, op: Aggregate) {
  if (!a) return null;
  if (op === 'count') return String(a.count);
  if (!a.amount) return null;
  return op === 'avg'
    ? a.count
      ? a.amount.div(a.count).toDecimalPlaces(12).toFixed()
      : null
    : a.amount.toFixed();
}
export function pivot(chart: Chart, view: View) {
  if (!accepts(chart, view)) throw Error('INVALID_VIEW');
  const rows = new Map<string, Key[]>(),
    columns = new Map<string, Key[]>(),
    table = new Map<string, Map<string, Total>>();
  const add = (r: string, c: string, leaf: Leaf) => {
    const row = table.get(r) ?? new Map<string, Total>();
    row.set(c, collect(row.get(c), leaf, view.op));
    table.set(r, row);
  };
  for (const leaf of chart.leaves) {
    if (!view.filters.every((f) => leaf.path[f.dim] === f.key)) continue;
    const row = view.rows.map((i) => leaf.path[i]),
      col = view.columns.map((i) => leaf.path[i]);
    const r = JSON.stringify(row),
      c = JSON.stringify(col);
    rows.set(r, row);
    columns.set(c, col);
    add(r, c, leaf);
    add('', c, leaf);
    add(r, '', leaf);
    add('', '', leaf);
  }
  return {
    rows: [...rows],
    columns: [...columns],
    value: (r = '', c = '') => number(table.get(r)?.get(c), view.op),
  };
}
