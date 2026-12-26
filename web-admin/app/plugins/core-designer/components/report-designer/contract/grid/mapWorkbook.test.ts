import { it, expect } from 'vitest';
import { blank, paste, change } from './commands';
import { mapWorkbook } from './mapWorkbook';
import { Coordinates } from './coordinates';
import { assemble, newGrid, view } from './workbook';

function report() {
  const base = blank('Audit', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'orders' },
    fields: [
      { id: 'amount', label: 'Amount', type: 'decimal', nullable: false },
      { id: 'day', label: 'Date', type: 'date', nullable: false },
    ],
    grain: ['day'],
    filters: [],
    orderBy: [],
  });
  const first = change(base, (d) => paste(d, { r: 0, c: 0 }, 'Gross\t0\nClosing\t-50'));
  const second = newGrid(base, 'Balance', 1);
  return assemble(
    first,
    [
      { layout: { ...first.layout, sheet: { name: 'Orders', position: 0 } }, page: base.page },
      { layout: second, page: base.page },
    ],
    0,
  );
}
it('preserves cell identity, reuses a measure and binds one period', () => {
  const source = report();
  const id = new Coordinates(source.layout).ref('B1', 0).cell;
  const next = mapWorkbook(
    source,
    ['B1', 'B2'].map((ref) => ({ ref, field: 'amount', tab: 0 })),
    'day',
  );
  expect(new Coordinates(next.layout).ref('B1', 0).cell).toBe(id);
  expect(next.measures).toHaveLength(1);
  expect(next.datasets[0].filters[0].value).toEqual({ kind: 'param', param: 'period' });
  expect(source.measures).toEqual([]);
  expect(view(next, 1).layout.sheet?.name).toBe('Balance');
});
it('rejects duplicate and nonnumeric targets atomically with coordinates', () => {
  const source = report();
  const b = { tab: 0, ref: 'B1', field: 'amount' };
  for (const ref of ['B1', 'A1', 'Z999']) {
    try {
      mapWorkbook(source, [b, { ...b, ref }], '');
      throw Error('accepted invalid mapping');
    } catch (e) {
      expect(e).toMatchObject({ token: 'Orders!' + ref });
    }
  }
  expect(source.measures).toHaveLength(0);
});
