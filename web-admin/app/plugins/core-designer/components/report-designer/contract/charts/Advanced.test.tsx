import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { advanced, advancedPlot } from './Advanced';
import { polygons } from './Channels';
import { project, type Chart } from './model';
const base: Chart = {
  spec: {
    id: 'point',
    dataset: 'main',
    title: 'Revenue',
    group: 'team',
    levels: ['team', 'town'],
    mark: 'bubble',
    aggregate: 'sum',
    field: 'amount',
    color: '#15448c',
  },
  leaves: [],
  labels: [],
};
describe('analytic charts and geographic data', () => {
  it('merges independent numeric channels without bias from null samples', () => {
    const result = project(
      {
        ...base,
        leaves: [
          {
            path: ['A', 'B'],
            count: 4,
            value: '1',
            channels: {
              x: { count: 1, total: '90' },
              size: { count: 3, total: '33' },
              order: { count: 1, total: '5' },
            },
          },
          {
            path: ['A', 'C'],
            count: 2,
            value: '2',
            channels: { x: { count: 2, total: '60' }, order: { count: 1, total: '2' } },
          },
        ],
      },
      [],
    );
    expect(result).toEqual([{ key: 'A', value: '3', axes: { x: 50, size: 33, order: 2 } }]);
  });
  it('uses only named closed geographic rings and rejects invalid latitude', () => {
    const input = (points: number[][]) =>
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { properties: { name: 'East' }, geometry: { type: 'Polygon', coordinates: [points] } },
        ],
      });
    const square = [
      [1, 1],
      [2, 1],
      [2, 2],
      [1, 2],
      [1, 1],
    ];
    expect(polygons(input(square))).toEqual([{ key: 'East', rings: [square] }]);
    expect(() => polygons(input(square.slice(0, -1)))).toThrow();
    expect(() => polygons(input([...square, [0, 91], [1, 1]]))).toThrow();
  });
  it.each(advanced)('renders %s without invalid geometry or marks for missing values', (shape) => {
    const values = ['0', '-1e+100', '1e+100', null];
    const out = advancedPlot(
      shape,
      { values, label: 'Value', color: '#15448c', mark: shape },
      ['A', 'B', 'C', 'D'],
      (i, _s, _box, node) => (
        <g key={i} data-mark={i}>
          {node}
        </g>
      ),
      values.map((_, i) => ({ x: 90 - i * 3, y: 23, size: i, order: 4 - i, toX: 112, toY: 35 })),
      100,
    );
    const svg = renderToStaticMarkup(<svg>{out}</svg>);
    expect(svg).not.toMatch(/NaN|Infinity|data-mark="3"/);
    expect(svg).toContain('data-mark="0"');
  });
});
