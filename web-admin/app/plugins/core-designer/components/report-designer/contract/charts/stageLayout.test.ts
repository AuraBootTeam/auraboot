import { it, expect } from 'vitest';
import { reconcile, moveFrames, valid } from './stageLayout';
const stage = reconcile({ items: [], effect: 'slide', theme: 'ocean', seconds: 5 }, [
  'a',
  'b',
  'c',
  'd',
  'e',
]);
it('packs by page while preserving explicit tile positions', () => {
  expect(stage.items.map((i) => i.page)).toEqual([1, 1, 1, 1, 2]);
  const next = reconcile(stage, ['b', 'e', 'g']);
  expect(next.items[1]).toEqual(stage.items[4]);
  expect(valid(next.items)).toBe(true);
});
it('rejects collisions and moves bundles atomically', () => {
  expect(moveFrames(stage.items, ['a'], { x: 2 })).toBe(stage.items);
  expect(moveFrames(stage.items, ['a', 'b'], { page: 2 })).toBe(stage.items);
  const next = moveFrames(stage.items, ['c', 'd'], { page: 2 });
  expect(next[2].page).toBe(2);
  expect(next[3].page).toBe(2);
  expect(valid(next)).toBe(true);
});
