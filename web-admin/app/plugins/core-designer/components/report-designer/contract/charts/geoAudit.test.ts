import { it, expect } from 'vitest';
import { mapView } from './geoAudit';
import { separateRoutes } from './geography';
import { exampleBoundaries, polygons, replaceLayer } from './Channels';
import type { Chart, Leaf } from './model';
import type { Dataset } from '../report';

const chart: Chart = {
  spec: {
    dataset: 'sales',
    id: 'places',
    group: 'sales',
    mark: 'region',
    title: 'Areas',
    color: '#123456',
    levels: ['state', 'county'],
    field: 'amount',
    aggregate: 'sum',
    regions: exampleBoundaries(['state', 'county']),
  },
  labels: ['State', 'County'],
  leaves: [
    { path: ['25', '25017'], value: '30', count: 2 },
    { path: ['25', '25025'], value: '60', count: 1 },
    { path: ['25', '44007'], value: '12', count: 1 },
    { path: ['25', null], value: '3', count: 1 },
    { path: ['44', '44007'], value: '8', count: 1 },
  ],
};
it('scopes multipart counties by parent, keeps leading zeros and distinguishes no data from no code', () => {
  const area = mapView(chart, ['25']);
  expect(area.issues).toEqual([undefined, undefined, 'parent', 'empty']);
  expect(area.unused).toHaveLength(12);
  expect(area.unused).not.toContain('44007');
  expect([area.all, area.mapped, area.excluded]).toEqual(['105', '90', '15']);
  expect(new Set(exampleBoundaries(['state']).map((r) => r.key))).toContain('09');
  expect(mapView(chart, ['44']).mapped).toBe('8');
});
it('uses weighted means and obeys incoming linked selection', () => {
  const avg = { ...chart, spec: { ...chart.spec, aggregate: 'avg' as const } };
  expect(mapView(avg, ['25']).mapped).toBe('30');
  expect(mapView(avg, ['25']).all).toBe('21');
  const picked = mapView(avg, ['25'], {
    group: 'sales',
    source: 'other',
    prefix: ['25'],
    keys: ['25017'],
  });
  expect(picked.all).toBe('15');
  expect(picked.rows).toHaveLength(1);
});
it('rejects orphan child imports and prevents removing a parent in use', () => {
  const file = (parentCode: unknown) =>
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          properties: { adcode: '25017', parentCode },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [2, 0],
                [0, 2],
                [0, 0],
              ],
            ],
          },
        },
      ],
    });
  const ds = {} as Dataset;
  expect(polygons(file(25), 'adcode', 'county')[0].parent).toBe('25');
  expect(() => polygons(file(' '), 'adcode', 'county')).toThrow();
  expect(() => replaceLayer(chart.spec, 'state', [], ds)).toThrow();
  expect(() =>
    replaceLayer(chart.spec, 'county', polygons(file(60), 'adcode', 'county'), ds),
  ).toThrow();
});
function trip(x: number, toX: number, value: string): Leaf {
  return {
    path: ['A'],
    count: 1,
    value,
    channels: Object.fromEntries(
      Object.entries({ x, toX, y: 10, toY: 5 }).map(([axis, n]) => [
        axis,
        { total: String(n), count: 1 },
      ]),
    ),
  };
}
it('keeps directions, recombines exact decimal amounts and accounts for rejected rows', () => {
  const missing = trip(30, 40, '5');
  delete missing.channels!.x;
  const sample = {
    ...chart,
    spec: { ...chart.spec, mark: 'flow' as const, regions: undefined, levels: ['state'] },
    leaves: [trip(1, 2, '0.1'), trip(1, 2, '0.2'), trip(2, 1, '1'), trip(1, 300, '9'), missing],
  };
  const view = mapView(sample, []);
  expect(view.rows).toHaveLength(4);
  expect(view.issues).toEqual([undefined, undefined, 'destination', 'origin']);
  expect([view.all, view.mapped, view.excluded]).toEqual(['15.3', '1.3', '14']);
  expect(view.balances[0].net).toBe('-0.3');
  expect(mapView({ ...sample, spec: { ...sample.spec, aggregate: 'max' } }, []).balances).toEqual(
    [],
  );
});
it('does not drop later pages or count islands twice', () => {
  const leaves = Array.from({ length: 300 }, (_, i) => ({
    path: ['25', String(i)],
    count: 1,
    value: '1',
  }));
  const view = mapView({ ...chart, leaves }, ['25']);
  expect(view.excluded).toBe('300');
  expect(view.rows).toHaveLength(300);
});
it('separates reverse segments without moving unrelated links or changing the direction', () => {
  const [first, second, last] = separateRoutes([
    [
      [0, 0],
      [100, 0],
    ],
    [
      [100, 0],
      [0, 0],
    ],
    [
      [10, 10],
      [10, 10],
    ],
  ]);
  expect(first).toEqual([
    [0, -8],
    [100, -8],
  ]);
  expect(second).toEqual([
    [100, 8],
    [0, 8],
  ]);
  expect(last).toEqual([
    [10, 10],
    [10, 10],
  ]);
});
