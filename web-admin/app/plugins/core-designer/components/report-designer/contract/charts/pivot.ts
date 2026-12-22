import Decimal from 'decimal.js';
import type { Chart, Key, Leaf } from './model';
const D = Decimal.clone({ precision: 48 });
type Aggregate = Chart['spec']['aggregate'];
export type Comparison =
  | { kind: 'measure' | 'ratio'; source: string; op: Aggregate }
  | { kind: 'distinct'; dim: number };
export type View = {
  comparisons?: Comparison[];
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
function tuple(chart: Chart) {
  const keys = chart.pivotKeys;
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    new Set(keys).size !== keys.length ||
    !keys.every((i) => Number.isInteger(i) && i >= 0 && i < chart.spec.levels.length)
  )
    return;
  return keys;
}
function alignment(base: Chart, peer: Chart) {
  const levels = peer.spec.levels;
  if (new Set(levels).size !== levels.length) return;
  if (peer.spec.dataset === base.spec.dataset)
    return base.spec.levels.map((id) => levels.indexOf(id));
  const left = tuple(base),
    right = tuple(peer);
  if (!left || !right || left.length !== right.length) return;
  return base.spec.levels.map((_, i) => right[left.indexOf(i)] ?? -1);
}
export function aligned(base: Chart, peer: Chart, v?: View) {
  const map = alignment(base, peer);
  if (!map) return false;
  if (!v || base.spec.dataset === peer.spec.dataset) return map.every((i) => i >= 0);
  return [...v.rows, ...v.columns, ...v.filters.map((f) => f?.dim)].every((i) => map[i] >= 0);
}
function relationKey(leaf: Leaf, keys: number[]) {
  const parts = keys.map((i) => leaf.path[i]);
  return parts.every((x) => typeof x === 'string') ? JSON.stringify(parts) : undefined;
}
export function metricKey(metric: Comparison) {
  return metric.kind === 'distinct'
    ? 'distinct:' + metric.dim
    : JSON.stringify([metric.kind, metric.source, metric.op]);
}
export function accepts(chart: Chart, v: View, charts: Chart[] = [chart]) {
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
  if (v.comparisons !== undefined) {
    const items = v.comparisons;
    if (
      !Array.isArray(items) ||
      items.length > 7 ||
      !items.every((m) => {
        if (!m) return false;
        if (m.kind === 'distinct') return dim(m.dim);
        if (m.kind !== 'measure' && m.kind !== 'ratio') return false;
        if (m.kind === 'measure' && m.source === v.source && m.op === v.op) return false;
        const peer = charts.find((c) => c.spec.id === m.source);
        return peer && aligned(chart, peer, v) && ops(peer).includes(m.op);
      }) ||
      new Set(items.map(metricKey)).size !== items.length
    )
      return false;
  }
  const ids = v.rows.concat(v.columns);
  return (
    ids.every(dim) &&
    new Set(ids).size === ids.length &&
    new Set(v.filters.map((f) => f?.dim)).size === v.filters.length &&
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
type Total = { count: number; amount?: Decimal; members?: Set<Key> };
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
function number(a: Total | undefined, op: Aggregate, rounded = true) {
  if (!a) return null;
  if (op === 'count') return String(a.count);
  if (!a.amount) return null;
  if (op !== 'avg') return a.amount.toFixed();
  if (!a.count) return null;
  const average = a.amount.div(a.count);
  return (rounded ? average.toDecimalPlaces(12) : average).toFixed();
}
export function pivot(chart: Chart, view: View, distinct?: number) {
  if (
    !accepts(chart, view) ||
    (distinct !== undefined &&
      (!Number.isInteger(distinct) || distinct < 0 || distinct >= chart.spec.levels.length))
  )
    throw Error('INVALID_VIEW');
  const rows = new Map<string, Key[]>(),
    columns = new Map<string, Key[]>(),
    table = new Map<string, Map<string, Total>>();
  const add = (r: string, c: string, leaf: Leaf) => {
    const row = table.get(r) ?? new Map<string, Total>();
    if (distinct === undefined) row.set(c, collect(row.get(c), leaf, view.op));
    else {
      const total: Total = row.get(c) ?? { count: 0, members: new Set<Key>() };
      const key = leaf.path[distinct];
      if (key !== null) total.members!.add(key);
      total.count = total.members!.size;
      row.set(c, total);
    }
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
    value: (r = '', c = '', rounded = true) =>
      number(table.get(r)?.get(c), distinct === undefined ? view.op : 'count', rounded),
  };
}

// Axis keys use the primary chart's field order. Other charts can declare
// those fields in any order or include more detailed dimensions.
export function compare(charts: Chart[], view: View) {
  const primary = charts.find((c) => c.spec.id === view.source);
  if (!primary || !accepts(primary, view, charts)) throw Error('INVALID_VIEW');
  const base = { ...view, comparisons: undefined };
  const main = pivot(primary, base);
  const coverage = new Map<string, { total: number; missing: number; excluded: number }>();
  const computed = new Map<string, typeof main>();
  const metrics = (view.comparisons ?? []).map((m) => {
    if (m.kind === 'distinct') return pivot(primary, base, m.dim).value;
    const key = JSON.stringify([m.source, m.op]);
    let next = computed.get(key);
    if (!next) {
      const peer = charts.find((c) => c.spec.id === m.source)!;
      const map = alignment(primary, peer)!;
      const index = (i: number) => map[i];
      const projected = {
        source: m.source,
        op: m.op,
        rows: base.rows.map(index),
        columns: base.columns.map(index),
        filters: base.filters.map((f) => ({ ...f, dim: index(f.dim) })),
      };
      let source = peer;
      if (primary.spec.dataset !== peer.spec.dataset) {
        const domain = new Set<string>(),
          matched = new Set<string>(),
          excluded = new Set<string>();
        const left = primary.pivotKeys!,
          right = peer.pivotKeys!;
        for (const leaf of primary.leaves) {
          if (!base.filters.every((f) => leaf.path[f.dim] === f.key)) continue;
          const id = relationKey(leaf, left);
          if (id !== undefined) domain.add(id);
        }
        // A semijoin at full relation grain prevents duplicate facts and orphan totals.
        const leaves = peer.leaves.filter((leaf) => {
          if (!projected.filters.every((f) => leaf.path[f.dim] === f.key)) return false;
          const id = relationKey(leaf, right);
          if (id === undefined) return false;
          if (!domain.has(id)) {
            excluded.add(id);
            return false;
          }
          matched.add(id);
          return true;
        });
        coverage.set(m.source, {
          total: domain.size,
          missing: domain.size - matched.size,
          excluded: excluded.size,
        });
        source = { ...peer, leaves };
      }
      next = pivot(source, projected);
      computed.set(key, next);
    }
    const value = next.value;
    if (m.kind === 'measure') return value;
    return (r = '', c = '') => {
      const a = main.value(r, c, false),
        b = value(r, c, false);
      if (a === null || b === null || new D(b).isZero()) return null;
      return new D(a).div(b).toDecimalPlaces(12).toFixed();
    };
  });
  return { ...main, metrics, coverage };
}
