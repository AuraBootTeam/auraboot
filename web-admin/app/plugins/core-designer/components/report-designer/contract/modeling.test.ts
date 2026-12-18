import { describe, expect, it } from 'vitest';
import { blank } from './grid/commands';
import { newBlockReport } from './blockCommands';
import type { MetricExpr, Parameter } from './report';
import { decimal, formulaText, operands, validDefault, validFormula } from './modeling';
const ds = {
  id: 'orders',
  source: { kind: 'model' as const, modelCode: 'order' },
  grain: ['region'],
  fields: [
    { id: 'region', type: 'string' as const, label: 'Region', nullable: false },
    { id: 'sales', type: 'decimal' as const, label: 'Sales', nullable: false },
  ],
  filters: [],
  orderBy: [],
};
const doc = newBlockReport(blank('Orders', ds));
const sales: MetricExpr = { kind: 'measure', measure: doc.measures[0].id };
const zero: MetricExpr = { kind: 'number', value: '0' };
const comparison: MetricExpr = { kind: 'binary', op: 'gt', left: sales, right: zero };
const conditional: MetricExpr = {
  kind: 'if',
  condition: comparison,
  then: { kind: 'round', scale: 2, value: { kind: 'abs', value: sales } },
  else: zero,
};
describe('Report metric authoring', () => {
  it('uses labels and preserves nested typed nodes', () => {
    expect(formulaText(conditional, doc)).toBe('IF((Sales > 0), ROUND(ABS(Sales), 2), 0)');
    expect(validFormula(conditional, doc, ds)).toBe(true);
  });
  it('rejects numeric predicates, boolean output and constant-only metrics', () => {
    expect(validFormula({ ...conditional, condition: sales }, doc, ds)).toBe(false);
    expect(validFormula(comparison, doc, ds)).toBe(false);
    expect(validFormula(zero, doc, ds)).toBe(false);
  });
  it('bounds recursive construction', () => {
    let e: MetricExpr = sales;
    for (let i = 0; i < 10; i++) e = { kind: 'abs', value: e };
    expect(validFormula(e, doc, ds)).toBe(false);
  });
  it('blocks missing and foreign dataset references', () => {
    expect(validFormula({ ...sales, measure: 'deleted' }, doc, ds)).toBe(false);
    expect(validFormula(sales, doc, { ...ds, id: 'other' })).toBe(false);
  });
  it('removes the entire downstream path from edit candidates in reverse declaration order', () => {
    const common = {
      kind: 'derived' as const,
      label: 'Test',
      dataset: 'orders',
      format: { kind: 'number' as const },
    };
    const candidates = operands(
      {
        ...doc,
        measures: [
          {
            ...common,
            id: 'nested',
            expr: { kind: 'abs', value: { kind: 'measure', measure: 'ratio' } },
          },
          { ...common, id: 'ratio', expr: conditional },
          ...doc.measures,
        ],
      },
      'orders',
      sales.measure,
    );
    expect(candidates).toEqual([doc.measures[1]]);
  });
  it('uses contract decimals and disallows exponent, NaN and excessive precision text', () => {
    for (const s of ['-1.20', '0', '0.05']) expect(decimal(s)).toBe(true);
    for (const s of ['01', 'NaN', '1e9', '9'.repeat(49), '']) expect(decimal(s)).toBe(false);
  });
  it('requires complete ordered date defaults or no default', () => {
    const p: Parameter = {
      id: 'month',
      label: 'Month',
      kind: 'dateRange',
      required: true,
      input: 'user',
    };
    expect(validDefault(p)).toBe(true);
    const start = '2026-12-01';
    expect(validDefault({ ...p, default: { start, end: start } })).toBe(true);
    for (const end of ['', '2026-11-30'])
      expect(validDefault({ ...p, default: { start, end } })).toBe(false);
  });
});
