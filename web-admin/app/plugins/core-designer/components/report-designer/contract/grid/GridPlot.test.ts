import { describe, it, expect } from 'vitest';
import { chartGeometry } from './GridPlot';
import type { GridSeries } from '../report';

function series(
  axis: GridSeries['axis'],
  values: (number | null)[],
  mark: GridSeries['mark'] = 'bar',
) {
  return { axis, values, mark, label: axis, source: 'amount', color: '#123456' };
}
describe('CellGrid chart geometry', () => {
  it('scales warnings independently, separates axis stacks and keeps signed totals finite', () => {
    const data = [
      series('left', [3, -2, 0, null]),
      series('right', [40, -4, 0, null]),
      series('left', [1, -6, 0, null]),
    ];
    const plan = chartGeometry(
      {
        category: 'area',
        series: data,
        stack: 'percent',
        threshold: '200',
        rightThreshold: '-300',
      },
      data,
      4,
    );
    expect(plan.axes).toEqual([
      { min: -100, max: 200 },
      { min: -300, max: 100 },
    ]);
    expect(plan.guides.map((g) => g.y)).toEqual([84, 348]);
    const [a, b, c] = plan.marks;
    expect(a[0]!.x + a[0]!.width).toBeCloseTo(b[0]!.x);
    expect(c[0]!.x).toEqual(a[0]!.x);
    expect(c[0]!.start).toEqual(a[0]!.end);
    expect(c[1]!.start).toEqual(a[1]!.end);
    expect(c[1]!.end).toEqual(348);
    expect(a[2]!.start).toBe(a[2]!.end);
    expect(Number.isFinite(a[2]!.end)).toBe(true);
    expect(b[3]).toBeNull();
  });
  it('retains all 160 dense marks but omits labels that collide', () => {
    const values = Array.from({ length: 80 }, (_, i) => (i % 2 ? -1234.5 : 9999));
    const data = [series('left', values), series('right', values, 'line')];
    const plan = chartGeometry(
      { category: 'area', series: data, labels: true, threshold: '100', rightThreshold: '100' },
      data,
      80,
    );
    const labels = plan.marks.flat().flatMap((p) => (p?.label ? [p.label] : []));
    expect(plan.marks.flat().filter(Boolean)).toHaveLength(160);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThan(160);
    labels.forEach((r, i) => {
      expect(r.x).toBeGreaterThanOrEqual(84);
      expect(r.x + r.width).toBeLessThanOrEqual(716);
      for (const b of labels.slice(0, i))
        expect(
          r.x + r.width <= b.x ||
            b.x + b.width <= r.x ||
            r.y + r.height <= b.y ||
            b.y + b.height <= r.y,
        ).toBe(true);
    });
  });
});
