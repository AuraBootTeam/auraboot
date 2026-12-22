import { describe, it, expect } from 'vitest';
import { edges, reachable, expression } from './lineage';
import { blank, change, paste } from './grid/commands';
import { manage, view } from './grid/workbook';

describe('report result lineage', () => {
  it('keeps direct, transitive and unrelated changes separate across a diamond', () => {
    const { inputs, outputs } = edges([
      {},
      { inputs: [0] },
      { inputs: [0] },
      { inputs: [1, 2] },
      { inputs: [3] },
      {},
    ]);
    expect(reachable(outputs, 0)).toEqual([
      [1, 1],
      [2, 1],
      [3, 2],
      [4, 3],
    ]);
    expect(reachable(inputs, 3)).toEqual([
      [1, 1],
      [2, 1],
      [0, 2],
    ]);
    expect(reachable(outputs, 5)).toEqual([]);
  });
  it('bounds traversal on repeated edges and cyclic or missing references', () => {
    expect(reachable([[1, 1, 99], [0]], 0)).toEqual([[1, 1]]);
    expect(
      reachable(
        Array.from({ length: 10000 }, (_, i) => [i + 1]),
        0,
      ),
    ).toHaveLength(9999);
  });
  it('renders the actual reference on an inactive sheet and no formula on an anonymous graph', () => {
    const base = blank('Orders', {
      id: 'orders',
      source: { kind: 'model', modelCode: 'order' },
      fields: [{ id: 'amount', type: 'decimal', nullable: false, label: 'Amount' }],
      grain: ['amount'],
      filters: [],
      orderBy: [],
    });
    const orders = manage(
      change(base, (d) => paste(d, { r: 0, c: 0 }, '4')),
      'rename',
      'Orders',
    );
    const summary = change(manage(orders, 'add', 'Summary'), (d) =>
      paste(d, { r: 0, c: 0 }, "='Orders'!A1*2"),
    );
    const node = { kind: 'CELL', target: summary.layout.cells[0].id };
    expect(expression(view(summary, 0), node)).toBe("='Orders'!A1*2");
    expect(expression(undefined, node)).toBeUndefined();
    expect(expression(summary, { kind: 'CELL' })).toBeUndefined();
  });
});
