import { expect, it } from 'vitest';
import { currentListScope, registerListScope } from './listScope';

it('never borrows selections from another list or a competing mounted page', () => {
  const scope = { filters: [], selected: ['a'], excluded: [], keyword: 'pump' };
  const remove = registerListScope((model) => (model === 'asset' ? scope : undefined));
  expect(currentListScope('asset')).toEqual(scope);
  expect(currentListScope('job')).toEqual({ unavailable: true });
  const duplicate = registerListScope(() => null);
  expect(currentListScope('asset')).toEqual({ unavailable: true });
  duplicate();
  remove();
  expect(currentListScope('asset')).toEqual({ unavailable: true });
});
