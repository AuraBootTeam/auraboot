import Decimal from 'decimal.js';
import { matches, project, type Chart, type Selection } from './model';

export function calendar(s: string) {
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(s)) return false;
  const day = s.length === 7 ? s + '-01' : s;
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}
export function growth(value: string | null, base: string | null | undefined) {
  if (value == null || base == null || new Decimal(base).isZero()) return null;
  const ratio = new Decimal(value).minus(base).div(new Decimal(base).abs()).times(100);
  return (ratio.gt(0) ? '+' : '') + ratio.toFixed(1) + '%';
}
export function trend(chart: Chart, selection?: Selection) {
  const axis = chart.labels.findIndex((_, i) => {
    const keys = chart.leaves.map((l) => l.path[i]).filter((k): k is string => !!k);
    return keys.length > 0 && keys.every((k) => calendar(k) && k.length === keys[0].length);
  });
  if (axis < 0) return;
  const leaves = chart.leaves.filter((l) => !selection || matches(l.path, selection));
  const series = project({ ...chart, leaves }, [], undefined, (l) => l.path[axis])
    .flatMap(({ key, value }) => (key ? [{ key, value }] : []))
    .sort((a, b) => a.key.localeCompare(b.key));
  const current = series.at(-1);
  if (!current) return;
  const key = current.key;
  const previous = new Date(key.length === 7 ? key + '-01' : key);
  if (key.length === 7) previous.setUTCMonth(previous.getUTCMonth() - 1);
  else previous.setUTCDate(previous.getUTCDate() - 1);
  const prior = previous.toISOString().slice(0, key.length);
  const year = String(Number(key.slice(0, 4)) - 1).padStart(4, '0') + key.slice(4);
  const compare = (date: string) => {
    const base = series.find((s) => s.key === date)?.value;
    return { date, base, rate: growth(current.value, base) };
  };
  return { series, current, prior: compare(prior), year: compare(year) };
}
export function completion(value: string | null, target: string) {
  if (value === null || !/^\d{1,30}(?:\.\d{1,12})?$/.test(target) || new Decimal(target).lte(0))
    return null;
  return new Decimal(value).times(100).div(target).toFixed(1) + '%';
}
