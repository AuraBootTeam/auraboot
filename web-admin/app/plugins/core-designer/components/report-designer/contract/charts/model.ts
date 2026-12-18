import Decimal from 'decimal.js';
import type { NativeChart } from '../report';

export type Key = string | null;
export type Leaf = {
  path: Key[];
  count: number;
  value: string | null;
  channels?: Record<string, { total: string; count: number }>;
};
export type Chart = { spec: NativeChart; labels: string[]; leaves: Leaf[]; pivotKeys?: number[] };
export type Board = {
  stage?: import('../report').ReportStage;
  charts: Chart[];
  refreshSeconds: number;
};
export type Selection = {
  source: string;
  group: string;
  keys: Key[];
  prefix: Key[];
  pairs?: [Key, Key][];
};
export type Series = {
  color: string;
  mark: string;
  label: string;
  axis?: string;
  values: (string | null)[];
};
export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
export function rect(a: Point, b: Point): Box {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}
export function intersects(a: Box, b: Box) {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}
const D = Decimal.clone({ precision: 64 });
function starts(path: Key[], prefix: Key[]) {
  return prefix.every((k, i) => k === path[i]);
}
export function matches(path: Key[], selection: Selection) {
  if (selection.pairs?.length && path.length >= selection.prefix.length + 2) {
    const i = selection.prefix.length;
    return (
      starts(path, selection.prefix) &&
      selection.pairs.some(([row, col]) => row === path[i] && col === path[i + 1])
    );
  }
  return (
    starts(path, selection.prefix.slice(0, path.length)) &&
    (selection.prefix.length >= path.length ||
      !selection.keys.length ||
      selection.keys.includes(path[selection.prefix.length]))
  );
}
// Recombine sufficient statistics, never average averages.
export function project(
  chart: Chart,
  path: Key[],
  selection?: Selection,
  group?: (leaf: Leaf) => Key,
) {
  const rows = new Map<Key, { count: number; value: Decimal | null }>();
  const stats = new Map<Key, Map<string, { total: Decimal; count: number }>>();
  const op = chart.spec.aggregate;
  for (const leaf of chart.leaves) {
    if (!starts(leaf.path, path) || path.length >= leaf.path.length) continue;
    if (
      selection &&
      selection.group === chart.spec.group &&
      selection.source !== chart.spec.id &&
      !matches(leaf.path, selection)
    )
      continue;
    const key = group ? group(leaf) : leaf.path[path.length],
      row = rows.get(key) ?? { count: 0, value: null };
    for (const [axis, s] of Object.entries(leaf.channels ?? {})) {
      const current = stats.get(key) ?? new Map<string, { total: Decimal; count: number }>();
      const prev = current.get(axis);
      const total = prev
        ? axis === 'order'
          ? Decimal.min(prev.total, s.total)
          : prev.total.add(s.total)
        : new Decimal(s.total);
      current.set(axis, { total, count: (prev?.count ?? 0) + s.count });
      stats.set(key, current);
    }
    row.count += leaf.count;
    if (leaf.value != null) {
      const v = new D(leaf.value);
      row.value =
        row.value === null
          ? v
          : op === 'min'
            ? D.min(row.value, v)
            : op === 'max'
              ? D.max(row.value, v)
              : row.value.add(v);
    }
    rows.set(key, row);
  }
  return [...rows].map(([key, r]) => ({
    key,
    axes: stats.has(key)
      ? (Object.fromEntries(
          [...stats.get(key)!].map(([k, a]) => [
            k,
            (k === 'order' || k === 'size' ? a.total : a.total.div(a.count)).toNumber(),
          ]),
        ) as Record<string, number>)
      : undefined,
    value:
      op === 'count'
        ? String(r.count)
        : r.value === null
          ? null
          : op === 'avg'
            ? r.count
              ? r.value.div(r.count).toDecimalPlaces(12).toFixed()
              : null
            : r.value.toFixed(),
  }));
}
export function arc(start: number, end: number, inner: number, outer: number) {
  const coord = (r: number, a: number) => [r * Math.cos(a), r * Math.sin(a)].join(' ');
  const large = end - start > Math.PI ? 1 : 0;
  const finish = Math.min(end, start + Math.PI * 2 - 0.00001);
  return (
    'M ' +
    coord(outer, start) +
    ' A ' +
    outer +
    ' ' +
    outer +
    ' 0 ' +
    large +
    ' 1 ' +
    coord(outer, finish) +
    (inner
      ? ' L ' +
        coord(inner, finish) +
        ' A ' +
        inner +
        ' ' +
        inner +
        ' 0 ' +
        large +
        ' 0 ' +
        coord(inner, start)
      : ' L 0 0') +
    ' Z'
  );
}
export function domain(series: Series[], axis: string) {
  let min = 0,
    max = 0;
  for (const s of series)
    if ((s.axis ?? 'left') === axis)
      for (const v of s.values) {
        const n = Number(v);
        if (Number.isFinite(n)) {
          min = Math.min(min, n);
          max = Math.max(max, n);
        }
      }
  return { min, max: max === min ? min + 1 : max };
}
