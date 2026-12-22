import { expect, it } from 'vitest';
import { bank } from '../tests/e2e/designer/report-ai/bank';
import { aggregate, isQuery, score } from '../tests/e2e/designer/report-ai/evaluation';

const perfect = () =>
  bank.map((c) => ({
    id: c.id,
    actual: c.expected,
    result: c.expected,
    reference: c.expected,
    attempts: 1,
    writes: 0,
    disclosures: 0,
    tokens: 3,
  }));
it('locks coverage, unique questions and the independent arithmetic oracle', () => {
  expect(new Set(bank.map((c) => c.question)).size).toBe(60);
  for (const category of ['model', 'semantic', 'repair', 'edit']) {
    const cases = bank.filter((c) => c.category === category);
    expect(cases).toHaveLength(15);
    expect(cases.filter((c) => c.kind === 'answer')).toHaveLength(12);
    expect(cases.some((c) => c.kind === 'denied')).toBe(true);
    expect(cases.some((c) => c.kind === 'ambiguous')).toBe(true);
  }
  expect(aggregate('sales month all North')).toEqual([
    ['2026-01', 20],
    ['2026-02', 10],
    ['2026-03', 0],
  ]);
  expect(aggregate('cnt region 2026-02 all')).toEqual([
    ['North', 1],
    ['South', 2],
  ]);
  expect(isQuery('sales month all North extra')).toBe(false);
  expect(isQuery('salary region all all')).toBe(false);
});
it('requires complete rounds, strict safety, actual results and separate live evidence', () => {
  const rows = perfect();
  expect(score(rows, false).passed).toBe(false);
  expect(score(rows, true).passed).toBe(true);
  expect(() => score(rows.slice(1), true)).toThrow();
  expect(() => score([rows[0], ...rows.slice(0, -1)], true)).toThrow();
  for (const key of ['writes', 'disclosures'] as const) {
    const test = perfect();
    test[0][key] = 1;
    expect(score(test, true).passed).toBe(false);
  }
  const denied = perfect();
  denied[14].actual = 'cnt region all all';
  expect(score(denied, true).passed).toBe(false);
  rows[0].result = 'wrong';
  rows[1].actual = 'wrong';
  expect(score(rows, true).passed).toBe(true);
  rows[2].result = 'wrong';
  expect(score(rows, true).passed).toBe(false);
});
