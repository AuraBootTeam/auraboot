import { inspectOutput } from './outputPolicy';
import { analysisSpec } from '~/framework/smart/charts/analysis-chart';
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
      analysisSpec(raw, 'line'),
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
    const doc = analysisReport(
      binding,
      {},
      'Orders',
      'cellGrid',
      analysisSpec(raw, 'bar'),
      'No.',
      '',
    );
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

describe('interactive and printed chart projections', () => {
  it.each(['bar', 'horizontalBar', 'line', 'area', 'donut', 'pie'])(
    'projects %s into both report modes',
    (mark) => {
      const binding = bindAnalysis(raw, ['region', 'ticket'])!;
      const spec = analysisSpec(raw, mark, 'macarons', false);
      for (const mode of ['block', 'cellGrid'] as const) {
        const doc = analysisReport(binding, {}, 'Orders', mode, spec, 'No.', '');
        expect(doc.charts).toMatchObject([
          {
            mark,
            aggregate: 'max',
            field: 'value2',
            levels: ['value1'],
            color: '#2ec7c9',
            group: 'analysis',
          },
        ]);
        if (doc.layout.kind === 'block')
          expect(doc.layout.blocks[0]).toMatchObject({
            legend: false,
            shape: ['bar', 'line', 'area'].includes(mark) ? 'cartesian' : mark,
            series: [
              {
                color: '#2ec7c9',
                mark: ['pie', 'donut'].includes(mark)
                  ? 'slice'
                  : mark === 'horizontalBar'
                    ? 'bar'
                    : mark,
              },
            ],
          });
      }
    },
  );
  it.each([
    ['pie', 15],
    ['horizontalBar', 28],
    ['line', 81],
  ] as const)('retains the live %s and all details when paper would overflow', (mark, limit) => {
    const source = { ...raw, limit };
    const doc = analysisReport(
      bindAnalysis(source, ['ticket', 'region'])!,
      {},
      'Orders',
      'block',
      analysisSpec(source, mark),
      'No.',
      '',
    );
    expect(doc.charts).toHaveLength(1);
    expect(doc.layout).toMatchObject({ blocks: [{ kind: 'table' }] });
    expect(doc.datasets[0].source).toMatchObject({ query: source });
  });
  it('links independent measures without summing BI aggregates', () => {
    const source: ChartDataSource = {
      ...raw,
      metrics: [...raw.metrics!, { field: 'pid', alias: 'orders', aggregation: 'count' }],
    };
    const doc = analysisReport(
      bindAnalysis(source, ['orders', 'region', 'ticket'])!,
      {},
      'Orders',
      'block',
      analysisSpec(source, 'area'),
      'No.',
      '',
    );
    expect(doc.charts).toMatchObject([
      { field: 'value2', aggregate: 'max', group: 'analysis' },
      { field: 'value3', aggregate: 'max', group: 'analysis' },
    ]);
  });
});

describe('published chart policy', () => {
  it.each([
    ['pie', 14],
    ['horizontalBar', 27],
    ['line', 80],
  ] as const)('keeps %s at capacity and blocks a required fallback one row over', (mark, max) => {
    for (const mode of ['block', 'cellGrid'] as const)
      for (const limit of [max, max + 1]) {
        const source = { ...raw, limit };
        const doc = analysisReport(
          bindAnalysis(source, ['ticket', 'region'])!,
          {},
          'Orders',
          mode,
          analysisSpec(source, mark),
          'No.',
          '',
        );
        const ok = mode === 'block' && limit === max;
        expect(inspectOutput(doc).charts.map((c) => c.mode)).toEqual([ok ? 'image' : 'detail']);
        expect(inspectOutput(doc).blocked).toBe(false);
        doc.page.requireCharts = true;
        expect(inspectOutput(doc).blocked).toBe(!ok);
        if (ok && doc.layout.kind === 'block') {
          doc.layout.blocks = doc.layout.blocks.filter((b) => b.kind !== 'chart');
          expect(inspectOutput(doc).blocked).toBe(true);
        }
      }
  });
});

it('rechecks the actual printable width after a stock or margin change', () => {
  const source = { ...raw, limit: 80 };
  const doc = analysisReport(
    bindAnalysis(source, ['ticket', 'region'])!, {}, 'Orders', 'block',
    analysisSpec(source, 'line'), 'No.', '',
  );
  doc.page.paper = { kind: 'standard', size: 'A4' };
  doc.page.orientation = 'portrait';
  doc.page.marginMm.left = 20;
  doc.page.marginMm.right = 20;
  expect(inspectOutput(doc).blocked).toBe(false);
  doc.page.marginMm.right = 20.01;
  expect(inspectOutput(doc).blocked).toBe(true);
  doc.page.orientation = 'landscape';
  expect(inspectOutput(doc).blocked).toBe(false);
});
