import { validPoint } from './geography';
import Decimal from 'decimal.js';
import { layer, layerRows } from './layers';
import { project, type Chart, type Key, type Leaf, type Selection } from './model';

const axes = ['x', 'y', 'toX', 'toY'];
const D = Decimal.clone({ precision: 64 });

export function mapView(chart: Chart, path: Key[], selection?: Selection) {
  const spec = chart.spec;
  const flow = spec.mark === 'flow';
  const groups = new Map<string, { key: Key; leaves: Leaf[] }>();
  // Keep exact endpoint tuples apart while retaining the original dimension as the event key.
  const rows = project(chart, path, selection, (leaf) => {
    const key = leaf.path[path.length];
    const route = flow
      ? axes.map((axis) => {
          const stat = leaf.channels?.[axis];
          return stat?.count ? new D(stat.total).div(stat.count).toString() : null;
        })
      : [];
    const id = JSON.stringify([key, ...route]);
    const group = groups.get(id) ?? { key, leaves: [] };
    group.leaves.push(leaf);
    groups.set(id, group);
    return id;
  }).map((row) => ({ ...row, ...groups.get(row.key!)! }));
  const { regions, names } = layerRows(spec, path, rows);
  const allShapes = layer(spec.regions ?? [], spec.levels, spec.levels[path.length]);
  const unused = new Set(names.keys());
  function reason(row: (typeof rows)[number]) {
    const { axes: a = {}, key } = row;
    if (regions) {
      if (key === null || !key.trim()) return 'empty';
      if (!names.has(key)) return allShapes.some((r) => r.key === key) ? 'parent' : 'unknown';
      unused.delete(key);
    } else {
      if (!validPoint(a.x, a.y)) return 'origin';
      if (flow && !validPoint(a.toX, a.toY)) return 'destination';
    }
    if (row.value == null || !Number.isFinite(Number(row.value))) return 'value';
    return undefined;
  }
  const issues = rows.map(reason);
  const ok: Leaf[] = [],
    bad: Leaf[] = [];
  const points = new Map<string, { incoming: Decimal; outgoing: Decimal }>();
  function endpoint(name: string, direction: 'incoming' | 'outgoing', v: string) {
    const point = points.get(name) ?? { incoming: new D(0), outgoing: new D(0) };
    point[direction] = point[direction].add(v);
    points.set(name, point);
  }
  rows.forEach((r, i) => {
    for (const leaf of r.leaves) (issues[i] ? bad : ok).push(leaf);
    if (flow && !issues[i] && (spec.aggregate === 'sum' || spec.aggregate === 'count')) {
      const a = r.axes!;
      endpoint(a.x + ', ' + a.y, 'outgoing', r.value!);
      endpoint(a.toX + ', ' + a.toY, 'incoming', r.value!);
    }
  });
  // Reuse sufficient statistics for non-additive measures, including weighted means.
  const metric = (leaves: Leaf[]) =>
    project({ ...chart, leaves }, path, undefined, () => null)[0]?.value ??
    (spec.aggregate === 'count' || spec.aggregate === 'sum' ? '0' : '—');
  const balances = Array.from(points, ([point, { incoming, outgoing }]) => ({
    point,
    incoming: incoming.toFixed(),
    outgoing: outgoing.toFixed(),
    net: incoming.minus(outgoing).toFixed(),
  }));
  return {
    rows,
    issues,
    balances,
    unused: [...unused],
    all: metric([...ok, ...bad]),
    mapped: metric(ok),
    excluded: metric(bad),
  };
}
