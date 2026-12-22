import { it, expect } from 'vitest';
import { validRule, advice, type PolicyRule } from './diagnostics';
import { audit, repair } from './quality';
import { blank, paste } from './grid/commands';
const t = (_: string, en: string) => en;
const make = () =>
  blank('Sales', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'orders' },
    fields: [{ id: 'amount', label: 'Amount', type: 'decimal', nullable: false }],
    grain: ['amount'],
    filters: [],
    orderBy: [],
  });
it('requires an explicit decision to guard a cell divisor and preserves the source', () => {
  const d = make();
  paste(d, { r: 0, c: 0 }, '42\t0\t=A1/B1');
  expect(audit(d, t)).toEqual([]);
  d.policy.divisionByZero = 'error';
  const findings = audit(d, t);
  expect(findings[0].fix?.manual).toBe(true);
  expect(findings[0].fix?.caption).toMatch(/IF/i);
  expect(audit(repair(d, findings), t)).toEqual([]);
  expect(audit(d, t)[0].where).toBe('C1');
  paste(d, { r: 0, c: 2 }, '=A1/(B1+0)');
  expect(audit(d, t)[0].fix).toBeUndefined();
});
it('rejects non-finite limits and blocking performance rules', () => {
  const r: PolicyRule = {
    name: 'Sample',
    scope: 'all',
    metric: 'ROWS',
    comparison: 'BELOW',
    threshold: 2,
    penalty: 10,
    blocking: true,
  };
  expect(validRule(r)).toBe(true);
  expect(validRule({ ...r, threshold: NaN })).toBe(false);
  expect(validRule({ ...r, metric: 'MILLIS' })).toBe(false);
  expect(validRule({ ...r, metric: 'COST', blocking: false })).toBe(true);
  expect(advice('PUSHDOWN', t)).toContain('filters');
  expect(advice('JOIN', t)).toContain('indexes');
});
