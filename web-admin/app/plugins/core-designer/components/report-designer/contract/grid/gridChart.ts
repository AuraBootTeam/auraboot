import type { GridChart, GridLayout } from '../report';
import { Coordinates, GridError, type Point } from './coordinates';
import { write } from './commands';

import { validateChart } from './chartVector';
export function mountChart(grid: GridLayout, p: Point, chart: GridChart, old?: Point) {
  const idx = new Coordinates(grid);
  validateChart(idx, chart);
  if (
    !idx.contains(p) ||
    (chart.floating &&
      !idx.contains({ r: p.r + chart.floating.rows - 1, c: p.c + chart.floating.columns - 1 }))
  )
    throw new GridError('BOUNDS');
  if (old) {
    const source = idx.get(old);
    if (!source?.chart || idx.get(p)?.chart) throw new GridError('SLOT');
    delete source.chart;
  }
  const anchor = idx.get(p) ?? write(grid, p, { kind: 'text', text: ' ' }, idx);
  anchor.chart = chart;
}
