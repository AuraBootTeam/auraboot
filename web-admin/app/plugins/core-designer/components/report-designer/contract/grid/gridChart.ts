import type { GridChart, GridLayout } from '../report';
import { Coordinates, GridError, address, type Point } from './coordinates';
import { mergeSlots, write } from './commands';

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

export type ChartArrangement = 'left' | 'right' | 'top' | 'bottom' | { dr: number; dc: number };

// Grid edges stay aligned when the designer zooms or a shared track is resized.
export function arrangeCharts(grid: GridLayout, ids: string[], mode: ChartArrangement): Point[] {
  const idx = new Coordinates(grid);
  const sources = new Set(ids);
  const plans = [...sources].map((id) => {
    const cell = idx.byId(id);
    const chart = cell.chart;
    if (!chart?.floating) throw new GridError('SLOT');
    const { r, c } = idx.point(id);
    return { cell, chart, r, c, ...chart.floating };
  });
  if (!plans.length) return [];
  const left = Math.min(...plans.map((x) => x.c)),
    right = Math.max(...plans.map((x) => x.c + x.columns));
  const top = Math.min(...plans.map((x) => x.r)),
    bottom = Math.max(...plans.map((x) => x.r + x.rows));
  const covered = mergeSlots(grid, idx);
  const used = new Set<string>();
  const targets = plans.map(({ r, c, columns, rows }) => {
    const p =
      typeof mode === 'object'
        ? { r: r + mode.dr, c: c + mode.dc }
        : {
            r: mode === 'top' ? top : mode === 'bottom' ? bottom - rows : r,
            c: mode === 'left' ? left : mode === 'right' ? right - columns : c,
          };
    if (!idx.contains(p) || !idx.contains({ r: p.r + rows - 1, c: p.c + columns - 1 }))
      throw new GridError('BOUNDS');
    const key = address(p),
      cell = idx.get(p);
    if (
      used.has(key) ||
      (cell?.chart && !sources.has(cell.id)) ||
      (covered.has(key) && covered.get(key) !== cell?.id)
    )
      throw new GridError('SLOT', 0, key);
    used.add(key);
    return p;
  });
  // Capture every source before moving. A target can be another selected chart's old anchor.
  if (targets.some((p, i) => p.r !== plans[i].r || p.c !== plans[i].c)) {
    for (const { cell } of plans) delete cell.chart;
    targets.forEach((p, i) => {
      const target = idx.get(p) ?? write(grid, p, { kind: 'text', text: ' ' }, idx);
      target.chart = plans[i].chart;
    });
  }
  return targets;
}

// Equal z-index follows the grid's row-major paint order, not cell creation order.
export function chartStack(grid: GridLayout, idx = new Coordinates(grid)) {
  return grid.cells
    .flatMap((cell) =>
      cell.chart?.floating
        ? [
            {
              id: cell.id,
              title: cell.chart.title,
              frame: cell.chart.floating,
              point: idx.point(cell.id),
            },
          ]
        : [],
    )
    .sort(
      (a, b) => a.frame.layer - b.frame.layer || a.point.r - b.point.r || a.point.c - b.point.c,
    );
}

export type StackMove = 'front' | 'back' | 'raise' | 'lower';
export function stackCharts(grid: GridLayout, ids: string[], move: StackMove) {
  const stack = chartStack(grid);
  const selected = new Set(ids);
  const forward = move === 'raise' || move === 'front';
  const order = forward ? [...stack] : [...stack].reverse();
  // Sweep from the leading edge so a contiguous selection moves as a unit.
  if (move === 'front' || move === 'back') {
    order.sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
  } else {
    for (let i = order.length - 2; i >= 0; i--) {
      if (selected.has(order[i].id) && !selected.has(order[i + 1].id))
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
    }
  }
  if (!forward) order.reverse();
  if (order.every((item, i) => item === stack[i])) return;
  // Keep tied slots where DOM order already paints the requested sequence.
  // Only a reversal of paint order requires a strictly higher layer.
  const gaps = order.map(({ point }, i) => {
    if (!i) return 0;
    const prior = order[i - 1].point;
    return Number(point.r < prior.r || (point.r === prior.r && point.c < prior.c));
  });
  let ceiling = 99;
  const levels = stack.map(({ frame }) => frame.layer);
  for (let i = levels.length - 1; i >= 0; i--) {
    levels[i] = Math.min(levels[i], ceiling);
    ceiling -= gaps[i];
  }
  if (ceiling < 1) throw new GridError('LAYERS');
  order.forEach(({ frame }, i) => {
    if (i) levels[i] = Math.max(levels[i], levels[i - 1] + gaps[i]);
    frame.layer = levels[i];
  });
}
