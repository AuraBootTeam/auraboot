import { describe, expect, it } from 'vitest';
import { attach, type Recipe } from './catalog';
import { fieldTrace } from './fieldTrace';
import type { Dataset } from './report';

function dataset(id: string): Dataset {
  return {
    id,
    source: { kind: 'model', modelCode: id },
    fields: ['region', 'price', 'weight', 'other'].map((key) => ({
      id: key,
      label: key,
      type: key === 'region' ? 'string' : 'decimal',
      nullable: false,
    })),
    grain: ['region'],
    filters: [],
    orderBy: [],
  };
}
const base = () => attach(undefined, dataset('sales'), [], 'Sales');
describe('field lineage', () => {
  it('preserves both branches of an expression and keeps order, drop and filter dependencies separate', () => {
    const r = base();
    r.steps = [
      { kind: 'clean', field: 'region', op: 'dropBlank', value: '', find: '' },
      { kind: 'sort', field: 'other', direction: 'desc' },
      { kind: 'dedupe', keys: ['region'] },
      {
        kind: 'calculate',
        id: 'adjusted',
        label: 'Adjusted',
        expr: {
          kind: 'if',
          condition: {
            kind: 'binary',
            op: 'gt',
            left: { kind: 'measure', measure: 'weight' },
            right: { kind: 'number', value: '0' },
          },
          then: { kind: 'abs', value: { kind: 'measure', measure: 'price' } },
          else: { kind: 'measure', measure: 'price' },
        },
      },
      { kind: 'filter', field: 'adjusted', op: 'gt', value: '1', find: '' },
    ];
    const { values, context } = fieldTrace(r, 5, 'adjusted');
    expect(values.map((n) => n.label)).toEqual(['Adjusted', 'weight', 'price']);
    expect(context.map((n) => n.kind)).toEqual([
      'filter',
      'dedupe',
      'sort',
      'clean',
      'source',
      'source',
    ]);
    expect(fieldTrace(r, 3, 'price').context.some((n) => n.index > 3)).toBe(false);
  });
  it('binds reused names to the previous stage and follows only the selected append mapping', () => {
    const r = attach(base(), dataset('returns'), [], 'Sales');
    r.steps = [
      {
        kind: 'append',
        dataset: 'returns',
        mapping: { price: 'other', weight: 'weight', region: 'region', other: 'price' },
      },
      {
        kind: 'group',
        keys: ['region'],
        metrics: [{ id: 'price', field: 'price', label: 'New price', op: 'sum' }],
      },
    ];
    const { values } = fieldTrace(r, 2, 'price');
    expect(values.map((n) => [n.dataset, n.label])).toEqual([
      [undefined, 'New price'],
      [undefined, 'price'],
      ['sales', 'price'],
      ['returns', 'other'],
    ]);
  });
  it('traces pivot categories as controls and distinguishes generated axis names from unpivot values', () => {
    const r = base();
    r.steps = [
      {
        kind: 'pivot',
        keys: ['other'],
        field: 'price',
        op: 'sum',
        axis: 'region',
        columns: [
          { value: 'East', id: 'east' },
          { value: 'West', id: 'west' },
        ],
      },
      {
        kind: 'unpivot',
        columns: ['east', 'west'],
        axis: 'area',
        id: 'amount',
        label: 'Amount',
        dropNull: true,
      },
    ];
    const trace = fieldTrace(r, 2, 'amount');
    expect(trace.values.map((n) => n.label)).toEqual(['Amount', 'East', 'West', 'price']);
    expect(trace.context.map((n) => n.label)).toContain('region');
    expect(trace.context.some((n) => n.operation === 'dropBlank')).toBe(true);
    expect(fieldTrace(r, 2, 'area').values.map((n) => n.operation)).toEqual(['columnNames']);
    expect(fieldTrace(r, 1, 'east').values.map((n) => n.label)).not.toContain('West');
  });
  it('resolves ratio inputs across weighted multi-hop joins and date-based summaries', () => {
    const r: Recipe = attach(
      attach(base(), dataset('bridge'), [], 'Sales'),
      dataset('payment'),
      [],
      'Sales',
    );
    r.joins[1].parent = 'bridge';
    r.joins[1].weightField = 'weight';
    r.document.measures = [
      {
        kind: 'aggregate',
        dataset: 'payment',
        id: 'paid',
        op: 'sum',
        label: 'Paid',
        field: 'price',
        format: { kind: 'number', scale: 2 },
      },
    ];
    r.summaries = [
      {
        id: 'opening',
        label: 'Opening',
        op: 'opening',
        dataset: 'sales',
        field: 'price',
        basis: 'other',
      },
    ];
    r.ratios = [{ id: 'share', label: 'Share', numerator: 'paid', denominator: 'opening' }];
    const { values, context } = fieldTrace(r, 0, 'share');
    expect(values.map((n) => n.label)).toEqual([
      'Share',
      'Paid',
      'price',
      'weight',
      'Opening',
      'price',
      'other',
    ]);
    expect(context.filter((n) => n.kind === 'join').map((n) => n.label)).toEqual([
      'sales → bridge',
      'bridge → payment',
    ]);
    expect(values.find((n) => n.label === 'weight')?.dataset).toBe('bridge');
  });
});
