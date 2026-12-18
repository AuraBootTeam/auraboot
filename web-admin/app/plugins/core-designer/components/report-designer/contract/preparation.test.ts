import { describe, it, expect } from 'vitest';
import { attach, ready, allowed } from './catalog';
import type { Dataset } from './report';
import { expression, move, projection, validName, type Transform } from './preparation';
import { formulaText } from './grid/language';

const root: Dataset = {
  id: 'sales',
  source: { kind: 'model', modelCode: 'sales' },
  fields: [
    { id: 'sku', label: 'SKU', type: 'string', nullable: false },
    { id: 'amount', label: 'Amount', type: 'decimal', nullable: false },
  ],
  grain: ['sku'],
  orderBy: [],
  filters: [],
};
const recipe = attach(undefined, root, [], 'test');
const pivot: Transform = {
  kind: 'pivot',
  axis: 'sku',
  keys: ['amount'],
  field: 'amount',
  op: 'sum',
  columns: [
    { id: 'east', value: 'E' },
    { id: 'west', value: 'W' },
  ],
};
const unpivot: Transform = {
  kind: 'unpivot',
  columns: ['east', 'west'],
  axis: 'area',
  id: 'total',
  label: 'Sum',
  dropNull: false,
};
describe('preparation', () => {
  it('round trips field expressions and dependencies', () => {
    const p = expression('=IF(@amount>0,ROUND(@amount*0.9,2),ABS(@amount))', root.fields);
    expect(p.dependencies).toEqual(['amount']);
    expect(expression(formulaText(p.expr!), root.fields)).toEqual(p);
  });
  it.each(['=@sku+1', '=@unknown', '=@amount>1', '=A1+1', '=ROUND(@amount,16)'])(
    'rejects invalid expression %s',
    (value) => expect(expression(value, root.fields).error).toBeTruthy(),
  );
  it('projects each prefix and grain without mutating the source', () => {
    const r = { ...recipe, steps: [pivot, unpivot] };
    expect(projection(r, 1).fields.map((f) => f.id)).toEqual(['amount', 'east', 'west']);
    expect(projection(r, 2).grain).toEqual(['amount', 'area']);
    expect(projection(r, 2).fields.map((f) => f.id)).toEqual(['amount', 'area', 'total']);
    expect(root.fields).toHaveLength(2);
  });
  it('moves steps immutably', () => {
    const list = [pivot, unpivot];
    expect(move(list, 0, 1)).toEqual([unpivot, pivot]);
    expect(list[0]).toBe(pivot);
    expect(move(list, -1, 0)).toEqual(list);
  });
  it('distinguishes appended leaves from joinable sources', () => {
    const r = attach(recipe, { ...root, id: 'extra' }, [], 'test');
    expect(ready(r)).toBe(false);
    r.steps = [{ kind: 'append', dataset: 'extra', mapping: { sku: 'sku', amount: 'amount' } }];
    expect(ready(r)).toBe(true);
    expect(allowed(r, 'sales', 'extra')).toBe(false);
  });
  it('validates contract identifiers', () => {
    expect(validName('revenue_01')).toBe(true);
    expect(validName('01-revenue')).toBe(false);
  });
});

it('preserves field bindings and grain across a distributed sort and deduplication', () => {
  const steps: Transform[] = [
    { kind: 'sort', field: 'amount', direction: 'desc' },
    { kind: 'dedupe', keys: ['sku'] },
  ];
  const distributed = { ...recipe, steps, distributed: true };
  expect(projection(distributed, 2)).toEqual(projection(recipe, 0));
  expect(move(steps, 1, 0)[1]).toEqual(steps[0]);
  expect(ready(distributed)).toBe(true);
});
