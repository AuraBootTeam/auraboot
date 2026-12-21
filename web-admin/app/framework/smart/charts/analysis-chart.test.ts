import { describe, it, expect } from 'vitest';
import {
  analysisMarks,
  analysisSpec,
  analysisPresentation,
  availableMarks,
} from './analysis-chart';
import { findRendererLeaks } from './chart-spec';
import type { ChartDataSource } from '../types/chart';
const query: ChartDataSource = {
  type: 'aggregate',
  modelCode: 'orders',
  dimensions: ['region'],
  metrics: [{ field: 'amount', aggregation: 'avg', alias: 'ticket' }],
  filters: [{ field: 'region', operator: 'eq', value: 'East' }],
  orderBy: [{ field: 'ticket', direction: 'desc' }],
  limit: 9,
};
describe('portable analysis chart', () => {
  it.each(analysisMarks)('round trips %s and keeps the BI request untouched', (mark) => {
    const before = structuredClone(query);
    const spec = analysisSpec(query, mark, 'vintage', false);
    expect(findRendererLeaks(spec)).toEqual([]);
    expect(spec.dataSource).toBe(query);
    expect(spec.filters).toEqual(before.filters);
    expect(spec.measures).toEqual([{ field: 'amount', aggregation: 'avg', label: 'ticket' }]);
    const view = analysisPresentation(spec);
    expect(view).toMatchObject({ mark, legend: false });
    expect(view.colors[0]).toBe('#d87c7c');
    if (mark !== 'table')
      expect(view.config).toMatchObject({
        style: { colorTheme: 'vintage', showLegend: false },
        linkage: { enabled: true, emitFilter: true, receiveFilter: true },
      });
    expect(query).toEqual(before);
  });
  it('keeps all fields instead of collapsing compound categories or series', () => {
    for (const dimensions of [[], ['region', 'store']])
      expect(availableMarks({ ...query, dimensions })).toEqual(['table']);
    const many = { ...query, metrics: Array(7).fill(query.metrics![0]) };
    expect(availableMarks(many)).toEqual(['table']);
    expect(analysisSpec({ ...many, metrics: many.metrics.slice(0, 2) }, 'donut').type).toBe(
      'table',
    );
    expect(analysisSpec(query, 'unknown').type).toBe('table');
  });
});
