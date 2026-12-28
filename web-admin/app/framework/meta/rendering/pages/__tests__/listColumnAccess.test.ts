import { describe, expect, it } from 'vitest';
import { deniedListFields, listColumnAccess } from '../list/listColumnAccess';

describe('list column access', () => {
  const schema = [{ field: 'line', permissionCode: 'line.read' }, { field: 'order' }];
  const columns = [{ field: 'line' }, { field: 'order' }];
  const filters = [{ fieldCode: 'line' }, { fieldCode: 'status' }];
  it('keeps a saved view and its chips from restoring a denied reference lookup', () => {
    const access = listColumnAccess(deniedListFields(schema, () => false));
    expect(columns.filter(access.showColumn)).toEqual([columns[1]]);
    expect(filters.filter(access.resolveFilter)).toEqual([filters[1]]);
  });
  it('retains granted and unconfigured references', () => {
    for (const access of [listColumnAccess(deniedListFields(schema, code => code === 'line.read')), listColumnAccess(deniedListFields([], () => false))]) {
      expect(columns.filter(access.showColumn)).toEqual(columns);
      expect(filters.filter(access.resolveFilter)).toEqual(filters);
    }
  });
});
