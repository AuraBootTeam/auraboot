import { describe, it, expect } from 'vitest';
import { blank, change } from './commands';
import { Coordinates, address } from './coordinates';
import {
  buildBlueprint,
  cycleReference,
  lineage,
  link,
  validBlueprint,
  type Blueprint,
} from './professional';
import { formulaText } from './language';
const base = blank('Sales', {
  id: 'sales',
  source: { kind: 'shared', code: 'prepared', version: 3 },
  fields: ['area', 'rep', 'year', 'month', 'sales', 'target'].map((id) => ({
    id,
    label: id,
    type: ['sales', 'target'].includes(id) ? 'decimal' : 'string',
    nullable: false,
  })),
  grain: ['rep', 'month'],
  filters: [],
  orderBy: [],
});
const b: Blueprint = {
  kind: 'matrix',
  rows: ['area', 'rep'],
  columns: ['year', 'month'],
  amount: 'sales',
  target: 'target',
  op: 'sum',
};
const apply = (kind: Blueprint['kind']) =>
  change(base, (d) => {
    buildBlueprint(d, { ...b, kind }, (s) => s);
  });
describe('professional layouts', () => {
  it('builds independent parent chains and recomputes both margins at their own grain', () => {
    const doc = apply('matrix'),
      idx = new Coordinates(doc.layout);
    const cell = idx.get({ r: 3, c: 2 })!;
    expect(lineage(doc.layout, idx, cell, 'left').map((c) => address(idx.point(c.id)))).toEqual([
      'A4',
      'B4',
    ]);
    expect(lineage(doc.layout, idx, cell, 'top').map((c) => address(idx.point(c.id)))).toEqual([
      'C2',
      'C3',
    ]);
    expect(idx.get({ r: 4, c: 3 })!.scope).toEqual({
      left: { mode: 'none' },
      top: { mode: 'none' },
    });
    expect(idx.get({ r: 3, c: 3 })!.scope.top.mode).toBe('none');
    expect(doc.layout.repeatHeaderRows).toBe(3);
    expect(doc.datasets).toEqual(base.datasets);
    expect(base.layout.cells).toHaveLength(0);
  });
  it('allows skipping a level and rejects off-axis picks atomically', () => {
    const doc = apply('matrix'),
      idx = new Coordinates(doc.layout),
      p = { r: 3, c: 2 };
    const patched = change(doc, (d) =>
      link(d.layout, p, 'left', { mode: 'explicit', cell: idx.get({ r: 3, c: 0 })!.id }),
    );
    expect(
      lineage(
        patched.layout,
        new Coordinates(patched.layout),
        new Coordinates(patched.layout).get(p)!,
        'left',
      ),
    ).toHaveLength(1);
    expect(() =>
      change(doc, (d) =>
        link(d.layout, p, 'top', { mode: 'explicit', cell: idx.get({ r: 3, c: 0 })!.id }),
      ),
    ).toThrow('PARENT');
  });
  it('computes attainment on totals with a zero guard', () => {
    const doc = apply('variance'),
      idx = new Coordinates(doc.layout);
    for (const r of [2, 3]) {
      const n = idx.get({ r, c: 5 })!.content;
      if (n.kind !== 'formula') throw Error('formula');
      expect(formulaText(n.expr, idx)).toContain(
        'IF(D' + (r + 1) + '=0,0,C' + (r + 1) + '/D' + (r + 1) + ')',
      );
    }
  });
  it('builds an ordered ledger without a column dimension', () => {
    const doc = apply('ledger');
    expect(doc.layout.columns).toHaveLength(3);
    expect(doc.page.orientation).toBe('portrait');
    expect(validBlueprint(doc, { ...b, columns: ['area'] })).toBe(false);
    expect(validBlueprint(doc, { ...b, amount: 'missing' })).toBe(false);
  });
  it('cycles four reference modes at the caret without changing adjacent tokens', () => {
    let source = '=SUM(AC12:B7)',
      at = 9;
    for (const ref of ['$AC$12', 'AC$12', '$AC12', 'AC12']) {
      const next = cycleReference(source, at)!;
      expect(next.text).toBe('=SUM(' + ref + ':B7)');
      source = next.text;
      at = next.at;
    }
  });
});
