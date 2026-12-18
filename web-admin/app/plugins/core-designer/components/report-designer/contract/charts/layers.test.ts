import { expect, it } from 'vitest';
import { polygons, replaceLayer } from './Channels';
import { layerRows } from './layers';
import type { NativeChart, Dataset } from '../report';
const ring = [
  [119, 29],
  [120, 29],
  [120, 30],
  [119, 29],
];
const file = (...properties: object[]) =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: properties.map((p, i) => ({
      id: i,
      properties: p,
      geometry: { type: 'Polygon', coordinates: [ring] },
    })),
  });
const city = polygons(file({ adcode: 330100, name: 'Hangzhou' }), 'adcode', 'city');
const districts = polygons(
  file({ code: '001', name: 'First' }, { code: '002', name: 'Second' }),
  'code',
  'district',
);
const chart: NativeChart = {
  mark: 'region',
  levels: ['city', 'district'],
  id: 'map',
  group: 'sales',
  title: 'Sales',
  dataset: 'orders',
  aggregate: 'count',
  color: '#112233',
  regions: [...city, ...districts],
};
const ds: Dataset = {
  id: 'orders',
  source: { kind: 'model', modelCode: 'orders' },
  fields: [],
  grain: [],
  filters: [],
  orderBy: [],
};
it('preserves text codes, feature IDs and numeric codes separately from display labels', () => {
  expect(city[0]).toEqual({ key: '330100', label: 'Hangzhou', level: 'city', rings: [ring] });
  expect(districts[0].key).toBe('001');
  expect(polygons(file({ name: 'A' }), 'id')[0].key).toBe('0');
});
it('rejects missing or ambiguous keys, and accepts multipart regions', () => {
  for (const code of [null, {}, false, ' ', 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(() => polygons(file({ code, name: 'A' }), 'code')).toThrow();
  expect(() => polygons(file({ name: 'A' }), 'adcode')).toThrow();
  expect(() =>
    polygons(file({ code: '1', name: 'A' }, { code: '1', name: 'B' }), 'code'),
  ).toThrow();
  expect(polygons(file({ code: '1', name: 'A' }, { code: '1', name: 'A' }), 'code')).toHaveLength(
    2,
  );
});
it('preserves unmatched values for reconciliation and scopes child shapes to current rows', () => {
  const result = layerRows(chart, ['330100'], [{ key: '001' }, { key: '1' }, { key: null }]);
  expect(result.regions).toEqual([districts[0]]);
  expect(result.missing).toEqual(['1', null]);
  expect(layerRows(chart, [], [{ key: '001' }]).missing).toEqual(['001']);
  expect(layerRows({ ...chart, levels: ['district', 'city'] }, [], []).regions).toEqual(districts);
});
it('replaces one level atomically and enforces aggregate geometry limits', () => {
  expect(replaceLayer(chart, 'city', [], ds).regions).toEqual(districts);
  expect(() => replaceLayer(chart, 'city', Array(249).fill(city[0]), ds)).toThrow();
  expect(() =>
    replaceLayer(
      chart,
      'city',
      [{ ...city[0], rings: Array(6).fill(Array(5000).fill([119, 29])) }],
      ds,
    ),
  ).toThrow();
  expect(chart.regions).toHaveLength(3);
});
