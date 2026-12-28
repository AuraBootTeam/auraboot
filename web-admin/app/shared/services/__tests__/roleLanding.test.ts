import { describe, expect, it } from 'vitest';
import { roleLanding } from '../roleLanding';

describe('role menu resolution', () => {
  const leaf = { path: '/inventory/pda-tasks', permissionCode: 'tasks.read', landingRole: 'operator' };
  const match = (path: string) => roleLanding([{ ...leaf, path }], ['operator'], () => true);

  it('requires one visible and permitted role leaf', () => {
    expect(match(leaf.path)).toBe(leaf.path);
    expect(roleLanding([leaf], ['operator'], () => false)).toBeUndefined();
    expect(roleLanding([{ visible: false, submenu: [leaf] }], ['operator'], () => true)).toBeUndefined();
    expect(roleLanding([leaf, { ...leaf, path: '/other' }], ['operator'], () => true)).toBeUndefined();
  });

  it.each(['//other.host', '/\\host', '/home', '/login', '/a/../home', '/%2fhost', '/home?x=1'])(
    'rejects unsafe or looping target %s', path => expect(match(path)).toBeUndefined(),
  );
});
