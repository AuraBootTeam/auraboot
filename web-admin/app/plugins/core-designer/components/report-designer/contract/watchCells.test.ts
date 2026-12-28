import { expect, it } from 'vitest';
import { validWatch, watchCells } from './watchCells';
it('distinguishes repeated headers from expanded or inconsistent values', () => {
  const box = { id: 'total', raw: '0', row: [], column: [] };
  expect(watchCells([box, box, { ...box, id: 'text', raw: '1,000' }])).toEqual([
    { id: 'total', raw: '0' },
  ]);
  for (const patch of [{ raw: '1' }, { raw: null }, { row: [1] }, { column: [1] }]) {
    expect(watchCells([box, { ...box, ...patch }, box])).toEqual([]);
  }
});
it('enforces the runtime decimal contract and recurring trend constraint', () => {
  const v = { cell: 'a', rule: 'GT' };
  for (const limit of [
    undefined,
    '',
    '+1',
    '1e3',
    '1,000',
    '1.',
    '1'.repeat(65),
    '0.' + '1'.repeat(33),
  ])
    expect(validWatch({ ...v, limit }, false)).toBe(false);
  expect(validWatch({ ...v, limit: '-0.01' }, true)).toBe(true);
  expect(validWatch({ ...v, rule: 'PRESENT' }, true)).toBe(true);
  expect(validWatch({ ...v, rule: 'RISE' }, true)).toBe(false);
  expect(validWatch({ ...v, rule: 'FALL' }, false)).toBe(true);
  expect(validWatch({ ...v, cell: ' ', rule: 'PRESENT' }, true)).toBe(false);
  expect(validWatch({}, true)).toBe(true);
});
