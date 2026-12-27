import { describe, expect, it } from 'vitest';
import { listProjection } from '../listProjection';

describe('plain table field hints', () => {
  const columns = [{ field: 'name' }, { field: 'status', hidden: true }, { field: 'name' }];
  it('keeps toggled columns and omits an action that only needs identity', () => {
    expect(
      listProjection(
        {},
        {
          columns: [
            ...columns,
            {
              isActionColumn: true,
              buttons: [{ code: 'view', action: { type: 'navigate', to: 'order_detail' } }],
            },
          ],
        },
      ),
    ).toBe('name,status');
  });
  it('leaves other data sources and unproven dependencies alone', () => {
    expect(listProjection({}, { columns }, { columns: [{ fieldCode: 'other' }] })).toBe('name,status,other');
    expect(listProjection({}, { columns }, {
      idField: 'uuid', groupByField: 'other',
      groupBy: [{ fieldCode: 'owner', aggregations: [{ fieldCode: 'price' }] }],
      conditionalFormats: [{ fieldCode: 'balance' }, { fieldCode: 'status' }],
    } as any)).toBe('name,status,uuid,other,owner,price,balance');
    expect(listProjection({}, { columns }, { groupByField: 'other.path' })).toBeUndefined();
    expect(listProjection({ dataSource: { type: 'api' } }, { columns })).toBeUndefined();
    expect(listProjection({}, { columns, bulkActions: [] })).toBeUndefined();
    for (const extra of [
      { field: '*' },
      { field: 'sum', expression: 'price * qty' },
      { field: 'name', renderType: 'custom' },
      {
        isActionColumn: true,
        buttons: [{ code: 'edit', when: 'owner', action: { type: 'navigate' } }],
      },
    ])
      expect(listProjection({}, { columns: [...columns, extra] })).toBeUndefined();
  });
});
