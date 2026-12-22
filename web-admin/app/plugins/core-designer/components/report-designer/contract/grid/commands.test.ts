import { paint, extendArea } from './sheet';
import { defineRegion } from './regions';
import { candidates } from './professional';
import { describe, it, expect } from 'vitest';
import { rectangle, Coordinates } from './coordinates';
import {
  setRowPagination,
  blank,
  change,
  clear,
  fill,
  merge,
  paste,
  selection,
  track,
  write,
} from './commands';
import { formulaText, parseFormula } from './language';
import type { CellGridReport } from '../report';

const start = { r: 0, c: 0 };
const end = { r: 0, c: 2 };
const doc = blank('Orders', {
  id: 'orders',
  source: { kind: 'model', modelCode: 'order' },
  fields: [{ id: 'amount', type: 'decimal', nullable: false, label: 'Amount' }],
  grain: ['amount'],
  filters: [],
  orderBy: [],
});
function at(d: CellGridReport, r: number, c: number) {
  const idx = new Coordinates(d.layout);
  const cell = idx.get({ r, c })!;
  if (cell.content.kind !== 'formula') throw Error('Not a formula');
  return formulaText(cell.content.expr, idx);
}
describe('atomic spreadsheet commands', () => {
  it('pastes forward references and fills mixed anchors across rows', () => {
    const base = change(doc, (d) => paste(d, start, '=$B1*C$1\t5\t2\r\nx\t6\t3\r\n'));
    const copy = change(base, (d) => fill(d.layout, { start, end: { r: 1, c: 0 } }));
    expect(at(copy, 1, 0)).toBe('=$B2*C$1');
    expect(base.layout.cells[3].content).toEqual({ kind: 'text', text: 'x' });
    expect(copy.layout.cells[3].id).toBe(base.layout.cells[3].id);
    expect(
      at(
        change(copy, (d) => track(d.layout, 'rows', 0)),
        2,
        0,
      ),
    ).toBe('=$B3*C$2');
    expect(
      at(
        change(copy, (d) => track(d.layout, 'columns', 1)),
        1,
        0,
      ),
    ).toBe('=$C2*D$1');
  });
  it('rejects partial writes, cycles and removal of formula inputs', () => {
    const base = change(doc, (d) => paste(d, start, '1\t2\t=SUM(A1:B1)'));
    expect(() => change(base, (d) => paste(d, { r: 0, c: 9 }, 'x\ty'))).toThrow('BOUNDS');
    expect(() => change(base, (d) => paste(d, start, '=C1'))).toThrow('CYCLE');
    expect(() => change(base, (d) => paste(d, start, '=SUM(A1:C1)'))).toThrow('CYCLE');
    expect(() => change(base, (d) => track(d.layout, 'columns', 0, true))).toThrow('REF');
    expect(() => change(base, (d) => clear(d.layout, selection(start)))).toThrow('REF');
    expect(at(base, 0, 2)).toBe('=SUM(A1:B1)');
    expect(base.layout.cells).toHaveLength(3);
  });
  it('extends a header on insert, rejects overlapping writes and splits without losing content', () => {
    const header = change(doc, (d) => paste(d, start, '收入'));
    const merged = change(header, (d) => merge(d.layout, { start, end }));
    expect(() => change(merged, (d) => paste(d, end, '覆盖'))).toThrow('OVERLAP');
    expect(() => change(merged, (d) => merge(d.layout, { start, end }))).toThrow('OVERLAP');
    const wider = change(merged, (d) => track(d.layout, 'columns', 1));
    expect(wider.layout.merges[0].columnSpan).toBe(4);
    const split = change(merged, (d) => {
      d.layout.merges = [];
    });
    expect(split).toEqual(header);
  });
  it('retains valid explicit parent bindings across structural edits', () => {
    const bound = change(doc, (d) => {
      const parent = write(d.layout, start, {
        kind: 'dimension',
        field: 'amount',
        expand: 'down',
        order: 'source',
      });
      write(d.layout, end, { kind: 'number', value: '1' }).scope.left = {
        mode: 'explicit',
        cell: parent.id,
      };
    });
    expect(() => change(bound, (d) => paste(d, start, '10'))).toThrow('PARENT');
    expect(() => change(bound, (d) => track(d.layout, 'columns', 0, true))).toThrow('REF');
    const inserted = change(bound, (d) => track(d.layout, 'columns', 1));
    expect(inserted.layout.cells[1].scope.left).toEqual({
      mode: 'explicit',
      cell: bound.layout.cells[0].id,
    });
  });
});

import { localTrial } from './localTrial';
describe('live formula feedback', () => {
  it('uses 38 digit decimal arithmetic, lazy branches, explicit division policy and first failing cell', () => {
    const source = change(doc, (d) =>
      paste(d, start, '1.005\t=ROUND(A1,2)\t=IF(A1=0,1/0,B1)\t=1/0\t=D1+3'),
    );
    const trial = (d: CellGridReport) => {
      const idx = new Coordinates(d.layout);
      const state = localTrial(d, idx);
      return (c: number) => state.values.get(idx.get({ r: 0, c })!.id);
    };
    expect(trial(source)(2)).toEqual({ kind: 'number', value: '1.01' });
    expect(
      trial(
        change(source, (d) => {
          d.policy.rounding = 'halfEven';
        }),
      )(2),
    ).toEqual({ kind: 'number', value: '1' });
    expect(trial(source)(3)).toEqual({ kind: 'number', value: null });
    expect(
      trial(
        change(source, (d) => {
          d.policy.divisionByZero = 'error';
        }),
      )(4),
    ).toMatchObject({ kind: 'error', code: 'DIV_ZERO', origin: source.layout.cells[3].id });
  });
  it('stops at unchanged values and recalculates inserted range members', () => {
    const source = change(doc, (d) => paste(d, start, '5\t10\t=SUM(A1:B1)\t=C1*0\t=D1+1'));
    const before = localTrial(source, new Coordinates(source.layout));
    const next = change(source, (d) => {
      track(d.layout, 'columns', 1);
      paste(d, { r: 0, c: 1 }, '6');
    });
    const idx = new Coordinates(next.layout);
    const trial = localTrial(next, idx, before);
    expect(trial.values).toEqual(localTrial(next, idx).values);
    expect(trial.values.get(idx.get({ r: 0, c: 3 })!.id)).toEqual({ kind: 'number', value: '21' });
    expect(trial.reused).toBe(1);
  });
});

describe('disjoint sheet editing', () => {
  it('styles a union once without changing original content or sharing the source style', () => {
    const initial = change(doc, (d) => paste(d, start, '1\t2\t3'));
    const next = change(initial, (d) =>
      paint(d, [{ start, end }, selection(start)], { bold: true, fill: '#003399' }),
    );
    expect(new Set(next.layout.cells.map((c) => c.style)).size).toBe(1);
    expect(next.styles).toHaveLength(initial.styles.length + 1);
    expect(initial.layout.cells[0].style).toBeUndefined();
    const copied = change(next, (d) =>
      paint(d, [selection({ r: 2, c: 2 })], {}, next.layout.cells[0]),
    );
    expect(copied.layout.cells.at(-1)?.style).toBe(next.layout.cells[0].style);
    expect(copied.layout.cells.at(-1)?.content.kind).toBe('text');
  });
  it('fills repeated mixed references up and right', () => {
    const base = change(doc, (d) => paste(d, start, '10\t=$A1+1\t=$A1+2\n20\t=$A2+1\t=$A2+2'));
    const area = { start: { r: 1, c: 1 }, end: { r: 1, c: 2 } };
    const next = change(base, (d) => fill(d.layout, extendArea(area, { r: 1, c: 5 }), area));
    expect(at(next, 1, 4)).toBe('=$A2+2');
    const source = { start: { r: 1, c: 3 }, end: { r: 1, c: 5 } };
    const up = change(next, (d) => fill(d.layout, extendArea(source, { r: 0, c: 4 }), source));
    expect(at(up, 0, 5)).toBe('=$A1+1');
  });
  it('ties region edges to track identity and rolls back boundary deletion, overlaps and crossing merges', () => {
    const saved = change(doc, (d) => {
      paste(d, start, 'A');
      defineRegion(d.layout, rectangle(start, { r: 0, c: 1 }), 2, 'across', 'orders');
    });
    expect(() => change(saved, (d) => track(d.layout, 'columns', 0, true))).toThrow('REGION');
    expect(() =>
      change(saved, (d) => defineRegion(d.layout, rectangle(start, end), 1, 'down', 'other')),
    ).toThrow('REGION');
    expect(() => change(saved, (d) => merge(d.layout, { start, end }))).toThrow('REGION');
    expect(saved.layout.regions).toHaveLength(1);
  });
  it('does not inherit a dimension across regions', () => {
    const saved = change(doc, (d) => {
      write(d.layout, start, { kind: 'dimension', field: 'amount', expand: 'down', order: 'asc' });
      defineRegion(d.layout, rectangle(start, start), 1, 'down', 'first');
    });
    expect(candidates(saved.layout, new Coordinates(saved.layout), end, 'left')).toEqual([]);
  });
});

describe('post-calculation formatting', () => {
  it('allows self predicates, rejects numeric conditions and guards deleted dependencies', () => {
    const source = change(doc, (d) => paste(d, start, '4\t2'));
    const idx = new Coordinates(source.layout);
    expect(() => parseFormula('=A1+1', idx, true)).toThrow();
    expect(() => parseFormula('=A1>B1', idx)).toThrow();
    const expr = parseFormula('=A1>B1', idx, true).expr;
    const ruled = change(source, (d) => {
      d.layout.cells[0].rules = [{ op: 'formula', expr, visual: 'icons' }];
    });
    expect(() => change(ruled, (d) => clear(d.layout, selection({ r: 0, c: 1 })))).toThrow();
    expect(ruled.layout.cells[0].rules?.[0].expr).toEqual(expr);
  });
  it('shifts relative rule references through fill and brush without aliasing', () => {
    const source = change(doc, (d) => paste(d, start, '4\t2\n5\t3'));
    const idx = new Coordinates(source.layout);
    const expr = parseFormula('=A1>$B$1', idx, true).expr;
    const ruled = change(source, (d) => {
      d.layout.cells[0].rules = [{ op: 'formula', expr, visual: 'scale' }];
    });
    const target = { r: 1, c: 0 };
    for (const next of [
      change(ruled, (d) => fill(d.layout, { start, end: target })),
      change(ruled, (d) =>
        paint(d, [selection(target)], {}, { origin: start, rules: ruled.layout.cells[0].rules }),
      ),
    ]) {
      const grid = new Coordinates(next.layout);
      expect(formulaText(grid.get(target)!.rules![0].expr!, grid)).toBe('=A2>$B$1');
      expect(formulaText(grid.get(start)!.rules![0].expr!, grid)).toBe('=A1>$B$1');
    }
  });
});

describe('grid chart anchors', () => {
  it('rejects mismatched and dangling references and preserves values on move', async () => {
    const { mountChart } = await import('./gridChart');
    const d = change(doc, (d) => paste(d, start, 'A\t1\nB\t2'));
    const [a, b, c, e] = ['A1', 'A2', 'B1', 'B2'].map(
      (k) => new Coordinates(d.layout).ref(k, 0).cell,
    );
    const chart = {
      category: a,
      categoryEnd: b,
      floating: { rows: 2, columns: 2, layer: 2 },
      series: [
        {
          source: c,
          end: e,
          label: 'Sales',
          mark: 'bar' as const,
          axis: 'left' as const,
          color: '#123456',
        },
      ],
    };
    expect(() =>
      change(d, (d) => mountChart(d.layout, end, { ...chart, categoryEnd: a })),
    ).toThrow();
    const base = change(d, (d) => mountChart(d.layout, start, chart));
    const moved = change(base, (d) => mountChart(d.layout, end, chart, start));
    expect(atCell(moved, a).content).toEqual({ kind: 'text', text: 'A' });
    expect(atCell(moved, a).chart).toBeUndefined();
    expect(new Coordinates(moved.layout).get(end)?.chart).toEqual(chart);
    expect(() =>
      change(moved, (d) => {
        d.layout.cells = d.layout.cells.filter((x) => x.id !== e);
      }),
    ).toThrow();
    function atCell(grid: CellGridReport, id: string) {
      return new Coordinates(grid.layout).byId(id);
    }
  });
});

describe('floating chart arrangements', () => {
  it('preserves anchors, cell content and reference identity through chained moves', async () => {
    const { mountChart, arrangeCharts } = await import('./gridChart');
    const base = change(doc, (d) => paste(d, start, 'Region\t1\t2'));
    const idx = new Coordinates(base.layout);
    const [a, b, c] = ['A1', 'B1', 'C1'].map((x) => idx.ref(x, 0).cell);
    const make = (layer: number) => ({
      category: a,
      floating: { rows: layer, columns: 1, layer },
      series: [
        {
          source: b,
          label: 'Value',
          mark: 'bar' as const,
          axis: 'left' as const,
          color: '#123456',
        },
      ],
    });
    const before = change(base, (d) => {
      mountChart(d.layout, start, make(1));
      mountChart(d.layout, { r: 0, c: 1 }, make(2));
    });
    expect(() => change(before, (d) => arrangeCharts(d.layout, [a, b], 'left'))).toThrow('SLOT');
    expect(() => change(before, (d) => arrangeCharts(d.layout, [a, b], { dr: -1, dc: 0 }))).toThrow(
      'BOUNDS',
    );
    const shifted = change(before, (d) => arrangeCharts(d.layout, [a, b], { dr: 0, dc: 1 }));
    const next = new Coordinates(shifted.layout);
    expect(next.byId(a).chart).toBeUndefined();
    expect(next.byId(b).chart).toEqual(make(1));
    expect(next.byId(c).chart).toEqual(make(2));
    for (const id of [a, b, c]) expect(next.byId(id).content).toEqual(idx.byId(id).content);
    expect(() => change(shifted, (d) => arrangeCharts(d.layout, [b], { dr: 0, dc: 1 }))).toThrow(
      'SLOT',
    );
    const bottom = change(shifted, (d) => arrangeCharts(d.layout, [b, c], 'bottom'));
    expect(new Coordinates(bottom.layout).get({ r: 1, c: 1 })?.chart).toEqual(make(1));
    const bottomIndex = new Coordinates(bottom.layout);
    const movedId = bottomIndex.get({ r: 1, c: 1 })!.id;
    const top = change(bottom, (d) => arrangeCharts(d.layout, [movedId, c], 'top'));
    expect(new Coordinates(top.layout).byId(b).chart).toEqual(make(1));
    const right = change(bottom, (d) => arrangeCharts(d.layout, [movedId, c], 'right'));
    expect(new Coordinates(right.layout).get({ r: 1, c: 2 })?.chart).toEqual(make(1));
    expect(new Coordinates(before.layout).byId(a).chart).toEqual(make(1));
  });
});

describe('floating chart layers', () => {
  it('uses paint order for ties, moves groups stably and never changes anchors or data', async () => {
    const { mountChart, chartStack, stackCharts } = await import('./gridChart');
    const base = change(doc, (d) => paste(d, start, 'A\tB\tC\tD'));
    const [a, b, c, e] = ['A1', 'B1', 'C1', 'D1'].map(
      (k) => new Coordinates(base.layout).ref(k, 0).cell,
    );
    const original = change(base, (d) => {
      for (const col of [3, 1, 2, 0])
        mountChart(
          d.layout,
          { r: 0, c: col },
          {
            category: a,
            floating: { rows: 2, columns: 2, layer: 99 },
            series: [{ source: b, label: 'Budget', mark: 'bar', axis: 'left', color: '#123456' }],
          },
        );
    });
    const ids = (x: CellGridReport) => chartStack(x.layout).map((item) => item.id);
    expect(ids(original)).toEqual([a, b, c, e]);
    const raised = change(original, (d) => stackCharts(d.layout, [b, a], 'raise'));
    expect(ids(raised)).toEqual([c, a, b, e]);
    expect(chartStack(raised.layout).map((x) => x.frame.layer)).toEqual([98, 99, 99, 99]);
    const lowered = change(raised, (d) => stackCharts(d.layout, [a, b], 'lower'));
    expect(ids(lowered)).toEqual(ids(original));
    const top = change(lowered, (d) => stackCharts(d.layout, [c, a], 'front'));
    expect(ids(top)).toEqual([b, e, a, c]);
    const bottom = change(top, (d) => stackCharts(d.layout, [a, c], 'back'));
    expect(ids(bottom)).toEqual([a, c, b, e]);
    expect(change(bottom, (d) => stackCharts(d.layout, [a, c], 'back'))).toBe(bottom);
    expect(bottom.layout.cells.map((x) => [x.id, x.content, x.chart?.series])).toEqual(
      original.layout.cells.map((x) => [x.id, x.content, x.chart?.series]),
    );
  });
});

it('switches between forced breaks and kept rows without changing the previous document', () => {
  const kept = change(doc, setRowPagination(2, 'keepWithNext', true));
  expect(kept.layout.rows[2].keepWithNext).toBe(true);
  const split = change(kept, setRowPagination(2, 'breakAfter', true));
  expect(split.layout.rows[2].breakAfter).toBe(true);
  expect(split.layout.rows[2].keepWithNext).toBeUndefined();
  expect(kept.layout.rows[2].keepWithNext).toBe(true);
  const reset = change(split, setRowPagination(2, 'breakAfter', false));
  expect(reset.layout.rows).toEqual(doc.layout.rows);
  const headers = change(reset, (d) => {
    d.layout.repeatHeaderRows = 1;
  });
  for (const i of [0, reset.layout.rows.length - 1]) {
    const next = change(headers, setRowPagination(i, 'keepWithNext', true));
    expect(next.layout.rows[i].keepWithNext).toBeUndefined();
  }
});
