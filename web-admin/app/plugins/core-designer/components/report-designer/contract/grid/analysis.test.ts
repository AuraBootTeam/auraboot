import { describe, it, expect } from 'vitest';
import { initial, cascade, visible } from './analysis';
describe('interactive hierarchy', () => {
  it('drops dependent choices and pagination while keeping the live filter', () => {
    const q = { ...initial(1), path: ['East', 'One', 'A'], minimum: '12', page: 3 };
    expect(cascade(q, 0, 'West')).toEqual({ ...q, path: ['West'], page: 0 });
    expect(cascade(q, 1).path).toEqual(['East']);
    expect(cascade(q, 1, null).path).toEqual(['East', null]);
    expect(q.path).toHaveLength(3);
  });
  it('keeps branches with identical children distinct', () => {
    const groups = [['East'], ['West'], ['East', 'A'], ['West', 'A'], ['East', 'A', 'B']].map(
      (path) => ({ path, count: 1, total: '10' }),
    );
    expect(visible(groups, 0, new Set())).toEqual(groups.slice(0, 2));
    expect(visible(groups, 0, new Set(['["East"]', '["East","A"]']))).toEqual([
      groups[0],
      groups[2],
      groups[4],
      groups[1],
    ]);
    expect(visible(groups, 1, new Set())).toEqual(groups.slice(2, 4));
  });
});
