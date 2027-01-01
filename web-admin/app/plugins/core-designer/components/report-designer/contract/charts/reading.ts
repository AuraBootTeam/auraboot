import Decimal from 'decimal.js';
import { calendar } from './periods';
import type { Chart, Key } from './model';

export const hues = [
  '#3265ed',
  '#0aa890',
  '#efa13f',
  '#8463d6',
  '#ce5779',
  '#207ba1',
  '#738d28',
  '#9b597a',
  '#4d6a94',
];
type Row = { key: Key; value: string | null };
export function dates(rows: Row[]) {
  const first = rows[0]?.key;
  return !!first && rows.every(({ key }) => !!key && key.length === first.length && calendar(key));
}
export function readableMark(spec: Chart['spec'], rows: Row[]) {
  const mark = spec.mark;
  if (mark === 'line' || mark === 'area') return rows.length > 1 && dates(rows) ? 'line' : 'bar';
  if (mark === 'pie' || mark === 'donut') {
    if (
      !['sum', 'count'].includes(spec.aggregate) ||
      rows.length < 2 ||
      rows.length > 9 ||
      rows.some((r) => r.value === null || new Decimal(r.value).lt(0)) ||
      !rows.some((r) => new Decimal(r.value!).gt(0))
    )
      return 'bar';
  }
  return mark;
}
// Collapse only equivalent representations. Keep mixed metrics and independent links.
export function overview(charts: Chart[]) {
  if (charts.length < 2 || charts.length > 3) return false;
  const base = charts[0].spec;
  if (
    base.mark !== 'bar' ||
    !['count', 'sum'].includes(base.aggregate) ||
    !['pie', 'donut'].includes(charts[1].spec.mark)
  )
    return false;
  if (
    charts[2] &&
    (!['area', 'line'].includes(charts[2].spec.mark) ||
      charts[2].leaves.some((l) => calendar(l.path[0] ?? '')))
  )
    return false;
  return charts.every(
    ({ spec }) =>
      spec.group === base.group &&
      spec.dataset === base.dataset &&
      spec.aggregate === base.aggregate &&
      spec.field === base.field &&
      !spec.channels &&
      spec.goal == null &&
      JSON.stringify(spec.levels) === JSON.stringify(base.levels),
  );
}
export function memberColors(chart: Chart, level: number) {
  const map = new Map<Key, string>();
  const members = [...new Set(chart.leaves.map((l) => l.path[level]))].sort();
  const used = new Set<number>();
  for (const k of members) {
    let code = 0;
    for (const c of k ?? '') code = (31 * code + c.charCodeAt(0)) >>> 0;
    let index = (hues.length + 3 - (code % hues.length)) % hues.length;
    while (used.size < hues.length && used.has(index)) index = (index + 1) % hues.length;
    used.add(index);
    map.set(k, hues[index]);
  }
  return map;
}
export function portions(rows: Row[]) {
  if (rows.some((r) => r.value === null || new Decimal(r.value).lt(0))) return;
  const sum = rows.reduce((s, r) => s.plus(r.value!), new Decimal(0));
  if (sum.gt(0)) return rows.map((r) => new Decimal(r.value!).times(100).div(sum).toFixed(1) + '%');
}
