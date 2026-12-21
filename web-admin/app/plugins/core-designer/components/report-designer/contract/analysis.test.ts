import { describe, it, expect } from 'vitest';
import { bindAnalysis } from './analysisBinding';
import { analysisReport } from './analysis';
import type { ChartDataSource } from '~/framework/smart/types/chart';

const raw: ChartDataSource = {
  type: 'aggregate',
  modelCode: 'orders',
  dimensions: ['region'],
  metrics: [{ field: 'amount', aggregation: 'avg', alias: 'ticket' }],
  orderBy: [{ field: 'ticket', direction: 'desc' }],
  filters: [{ field: 'region', operator: 'eq', value: 'South' }],
  limit: 8,
};
describe('BI analysis handoff', () => {
  it('keeps query identity, labels and chart without persisting rows', () => {
    const binding = bindAnalysis(raw, ['ticket', 'region'], 'turn')!;
    const doc = analysisReport(
      binding,
      { ticket: 'Average', region: 'Region' },
      'Orders',
      'block',
      'line',
      'No.',
      'Note',
    );
    expect(doc.datasets[0].source).toEqual({ kind: 'analysis', analysisId: 'turn', query: raw });
    expect(doc.layout).toMatchObject({
      kind: 'block',
      blocks: [
        { kind: 'chart', series: [{ mark: 'line' }] },
        { kind: 'table', grandTotal: false, columns: [{ label: 'Region' }, { label: 'Average' }] },
      ],
    });
    expect(doc.description).toBe('Note');
    expect(doc.measures[0]).toMatchObject({ op: 'max', field: 'value2' });
  });
  it('uses a unique row parent for tied metrics, not a sum across groups', () => {
    const binding = bindAnalysis({ ...raw, dimensions: ['region', 'team'] }, [
      'ticket',
      'team',
      'region',
    ])!;
    const doc = analysisReport(binding, {}, 'Orders', 'cellGrid', 'bar', 'No.', '');
    if (doc.layout.kind !== 'cellGrid') throw Error();
    const data = doc.layout.cells.filter((c) => c.row === 'r2');
    expect(data).toHaveLength(4);
    expect(data[0].content).toMatchObject({ field: 'position', order: 'source' });
    for (const child of data.slice(1))
      expect(child.scope.left).toEqual({ mode: 'explicit', cell: data[0].id });
  });
  it('retains governed time ranges and handles a scalar result', () => {
    const query: ChartDataSource = {
      ...raw,
      semanticModelCode: 'sales',
      timeRange: { field: 'created', preset: 'last_month' },
      dimensions: [],
      metrics: [{ field: 'sales_total', aggregation: 'sum' }],
    };
    expect(bindAnalysis(query, ['sales_total'])?.query).toEqual(query);
    expect(
      bindAnalysis({ ...query, semanticModelCode: undefined }, ['sales_total']),
    ).toBeUndefined();
  });
  it('fails closed on mismatched keys, unsupported clauses, collisions and invalid limits', () => {
    for (const override of [
      { limit: 0 },
      { limit: 1001 },
      { keyword: 'lost' },
      { dimensions: ['Ticket'] },
      { type: 'static' as const },
    ])
      expect(bindAnalysis({ ...raw, ...override }, ['region', 'ticket'])).toBeUndefined();
    expect(bindAnalysis(raw, ['region', 'other'])).toBeUndefined();
  });
});
