import type { GridChart } from '../report';
import { Coordinates, GridError } from './coordinates';
export function chartVector(idx: Coordinates, start: string, end = start) {
  const sheet = idx.owner(start),
    a = sheet.point(start),
    b = sheet.point(end);
  if (a.r > b.r || a.c > b.c || (a.r !== b.r && a.c !== b.c) || b.r - a.r + b.c - a.c >= 80)
    throw new GridError('REF');
  const ids: string[] = [];
  for (let i = 0; i <= b.r - a.r + b.c - a.c; i++) {
    const v = sheet.get({ r: Math.min(b.r, a.r + i), c: Math.min(b.c, a.c + i) });
    if (!v) throw new GridError('EMPTY');
    ids.push(v.id);
  }
  return ids;
}

export function validateChart(idx: Coordinates, chart: GridChart) {
  const length = chartVector(idx, chart.category, chart.categoryEnd).length;
  if (chart.titleCell) idx.owner(chart.titleCell);
  for (const s of chart.series)
    if (chartVector(idx, s.source, s.end).length !== length) throw new GridError('REF');
}
