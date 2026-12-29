import { expect, it } from 'vitest';
import { stageChanges } from './stageChanges';
const a = { id: 'a', label: 'Store', nullable: false, type: 'string' as const };
const b = { ...a, id: 'b', label: 'Amount', type: 'decimal' as const };
const before = { fields: [a, b], grain: ['a', 'b'] };
it('ignores presentation order and matches stable field ids', () => {
  expect(stageChanges(before, { fields: [b, a], grain: ['b', 'a'] })).toEqual({
    added: [],
    removed: [],
    changed: [],
    grainChanged: false,
  });
});
it('distinguishes a relabel from a removed and reintroduced label', () => {
  expect(
    stageChanges(before, {
      fields: [
        { ...a, label: 'Region' },
        { ...b, id: 'total' },
      ],
      grain: ['a'],
    }),
  ).toEqual({ added: ['Amount'], removed: ['Amount'], changed: ['Region'], grainChanged: true });
});
