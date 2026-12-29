import { expect, it } from 'vitest';
import { coverRuns } from '../coverRuns';

it('only shares consecutive covers and preserves all record actions in source order', () => {
  const items = ['a', 'a', 'b', 'a'].map((imageUrl, id) => ({ imageUrl, id }));
  const runs = coverRuns(items, true);
  expect(runs.map(run => run.length)).toEqual([2, 1, 1]);
  expect(runs.flat()).toEqual(items);
  expect(coverRuns(items, false)).toHaveLength(4);
});
