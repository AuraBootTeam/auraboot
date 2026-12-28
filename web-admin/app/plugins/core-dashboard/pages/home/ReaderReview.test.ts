import { describe, it, expect } from 'vitest';
import { start, drill } from './exploration';
import { trustState, type SourceCard } from './BusinessCatalog';
import { reviewPlan } from './ReaderReview';

const base = start('Counts', {
  id: 'orders',
  source: { kind: 'shared', code: 'counts', version: 2 },
  fields: [
    { id: 'region', label: 'Warehouse', type: 'string', nullable: false },
    { id: 'amount', label: 'Count', type: 'integer', nullable: false },
  ],
  filters: [
    {
      field: 'region',
      operator: 'ne',
      missing: 'reject',
      value: { kind: 'literal', value: 'Blocked' },
    },
  ],
  grain: ['region'],
  orderBy: [],
});
describe('reader reconciliation', () => {
  it('keeps authorized source version and prior constraints when focusing a group', () => {
    const p = reviewPlan(base, 'region', 'amount');
    const focus = drill(p, { key: ['Central'], values: { checked: 400 } });
    expect(focus.ds.source).toEqual(base.ds.source);
    expect(focus.ds.filters).toHaveLength(2);
    expect(focus.ds.filters[0]).toEqual(base.ds.filters[0]);
    expect(focus.ds.filters[1].value).toMatchObject({ value: 'Central' });
    expect(p.measures[0]).toMatchObject({ op: 'sum', field: 'amount' });
    expect(base.rows).toHaveLength(0);
  });
  it.each([
    ['amount', 'region'],
    ['missing', 'amount'],
    ['region', 'missing'],
  ])('rejects an invalid selection %s %s', (a, m) =>
    expect(() => reviewPlan(base, a, m)).toThrow('REVIEW_FIELDS'),
  );
  it('rejects raw model access', () => {
    expect(() =>
      reviewPlan(
        { ...base, ds: { ...base.ds, source: { kind: 'model', modelCode: 'counts' } } },
        'region',
        'amount',
      ),
    ).toThrow('REVIEW_FIELDS');
  });
});
describe('certified coverage', () => {
  const source: SourceCard = {
    code: 'abc',
    title: 'Orders',
    revision: 1,
    published: '2026-04-01',
    sources: 2,
    steps: 2,
    decision: 1,
    certified: true,
    dataAsOf: '2026-03-01T00:00:00Z',
    freshnessHours: 1,
    freshness: 'CURRENT',
  };
  const end = Date.parse('2026-03-01T01:00:00Z');
  it('computes expiry from data coverage rather than release time', () => {
    expect(trustState(source, end - 1)).toEqual({ state: 'CURRENT', expiry: end });
    expect(trustState(source, end).state).toBe('STALE');
    expect(trustState({ ...source, freshness: 'STALE' }, end - 1).state).toBe('STALE');
  });
  it('never infers freshness from withdrawn or incomplete coverage', () => {
    for (const v of [{ certified: false }, { dataAsOf: 'bad' }, { freshnessHours: 0 }])
      expect(trustState({ ...source, ...v }, end - 1)).toEqual({ state: 'UNKNOWN' });
  });
});
