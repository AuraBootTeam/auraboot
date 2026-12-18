import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { heatPage, heatPlot } from './heatmap';
import { project, type Chart, type Selection } from './model';
const base: Chart = {
  spec: {
    id: 'm',
    mark: 'heatmap',
    title: 'Revenue',
    dataset: 'orders',
    levels: ['region', 'channel', 'store'],
    aggregate: 'avg',
    field: 'amount',
    group: 'g',
    color: '#2454b8',
  },
  labels: ['Region', 'Channel', 'Store'],
  leaves: [
    { path: ['A', 'X', '1'], value: '90', count: 3 },
    { path: ['A', 'X', '2'], value: '10', count: 1 },
    { path: ['A', 'Y', '1'], value: '0', count: 1 },
    { path: ['B', 'Y', '2'], value: '-70', count: 2 },
    { path: ['B', null, '3'], value: null, count: 0 },
  ],
};
const first = () => heatPage(base, [], undefined, 0, 0, String);
describe('heatmap pairs', () => {
  it('uses weighted values and disambiguates absent, null and zero', () => {
    const page = first();
    expect(page.cells.map((c) => c.value)).toEqual(['25', '0', '-35', null]);
    expect(page.layout.positions).toEqual([
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 2],
    ]);
    const svg = renderToStaticMarkup(
      <svg>
        {heatPlot(
          page.layout,
          {
            mark: 'heatmap',
            color: '#2454b8',
            label: 'Revenue',
            values: page.cells.map((c) => c.value),
          },
          (i, s, b, content) => (
            <g key={i}>{content}</g>
          ),
          'missing',
        )}
      </svg>,
    );
    expect(svg.match(/data-empty="true"/g)).toHaveLength(2);
    expect(svg).toContain('>—<');
    expect(svg).toContain('>0<');
    expect(svg).not.toMatch(/NaN|Infinity/);
  });
  it('matches exact pairs for peer charts and projects only the shared prefix on shorter peers', () => {
    const selection: Selection = {
      source: 'm',
      prefix: [],
      group: 'g',
      keys: ['A', 'B'],
      pairs: [
        ['A', 'X'],
        ['B', 'Y'],
      ],
    };
    const peer = { ...base, spec: { ...base.spec, id: 'other' } };
    expect(project(peer, [], selection).map((r) => r.value)).toEqual(['25', '-35']);
    expect(
      project(
        {
          ...peer,
          leaves: [
            { path: ['A'], value: '8', count: 1 },
            { path: ['Z'], value: '11', count: 1 },
          ],
        },
        [],
        selection,
      ).map((r) => r.value),
    ).toEqual(['8']);
    expect(heatPage(base, [], selection, 0, 0, String).count).toBe(4);
    expect(heatPage(peer, ['A'], selection, 0, 0, String).cells.map((c) => c.pair)).toEqual([
      ['X', '1'],
      ['X', '2'],
    ]);
  });
  it('scales signed values outside binary floating point range without nonfinite SVG attributes', () => {
    const values = ['-1e400', '1e-400', '0'];
    const chart = {
      ...base,
      leaves: values.map((value, i) => ({ path: ['A', String(i)], value, count: 1 })),
    };
    const page = heatPage(chart, [], undefined, 0, 0, String);
    expect(page.layout.limit).toBe('1e+400');
    expect(page.layout.negative).toBe(true);
    const svg = renderToStaticMarkup(
      <svg>
        {heatPlot(
          page.layout,
          { mark: 'heatmap', color: '#ffffff', label: 'Revenue', values },
          (i, s, b, node) => (
            <g key={i}>{node}</g>
          ),
          'missing',
        )}
      </svg>,
    );
    expect(svg).not.toMatch(/NaN|Infinity/);
    expect(svg).toContain('1e-400');
    expect(svg).toContain('#b8433e');
  });
  it('keeps sparse axes bounded and uses a shared intensity scale across pages', () => {
    const chart = {
      ...base,
      leaves: Array.from({ length: 1000 }, (_, i) => ({
        path: [String(i), String(i), 'x'],
        value: String(i),
        count: 1,
      })),
    };
    const last = heatPage(chart, [], undefined, 999, 999, String);
    expect(last.cells).toHaveLength(4);
    expect(last.vertical.pages).toBe(167);
    expect(heatPage(chart, [], undefined, 0, 0, String).layout.limit).toBe('999');
    expect(heatPage(chart, [], undefined, 1, 2, String).cells).toHaveLength(0);
  });
  it('distinguishes separators, nulls, empty strings and numeric-looking text', () => {
    const leaves = [
      ['a / b', 'c'],
      ['a', 'b / c'],
      ['', null],
      [null, ''],
      ['01', '1'],
    ].map((path) => ({ path, value: '1', count: 1 }));
    expect(
      heatPage({ ...base, leaves }, [], undefined, 0, 0, String).cells.map((c) => c.pair),
    ).toEqual(leaves.map((l) => l.path));
  });
});
