import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { blank, paste, change } from './commands';
import { mapWorkbook } from './mapWorkbook';
import { Coordinates } from './coordinates';
import { attach, suggest, compareWorkbook, normalizeCaption } from './workbookProof';
import { assemble, newGrid, view, tabs } from './workbook';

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

function template() {
  const next = structuredClone(report());
  next.datasets[0].fields[0].label = 'Gross';
  return {
    next,
    originals: new Map(),
    warnings: [],
    sheets: 2,
    cells: 4,
    formulas: 0,
    conditions: 0,
    sheetsInfo: [],
  };
}
it('reuses explicit mappings by structure across regenerated ids and changed samples', () => {
  const src = template(),
    plan = suggest(src);
  expect(plan.bindings).toEqual([{ ref: 'B1', tab: 0, field: 'amount' }]);
  const manual = [...plan.bindings, { ref: 'B2', tab: 0, field: 'amount' }];
  const doc = attach(mapWorkbook(src.next, manual, ''), plan.proof, manual, []);
  const again = template();
  again.next.workbookProof = doc.workbookProof;
  again.next.layout.cells.find((c) => c.content.kind === 'number')!.content = {
    kind: 'number',
    value: '88',
  };
  expect(suggest(again)).toMatchObject({ reuse: true, bindings: manual });
  const fields = again.next.datasets[0].fields;
  fields[0].type = 'integer';
  expect(suggest(again).issues).toContainEqual({ at: 'Orders!B2', reason: 'type' });
  fields.push({ ...fields[0], id: 'copy' });
  expect(suggest(again).issues).toContainEqual({ at: 'Orders!B1', reason: 'duplicate' });
  fields.shift();
  expect(suggest(again).issues).toContainEqual({ at: 'Orders!B1', reason: 'missing' });
  again.next.layout.cells.find((c) => c.content.kind === 'text')!.content = {
    kind: 'text',
    text: 'Other',
  };
  expect(suggest(again).reuse).toBe(false);
});
it('checks grouped orders headers, formulas, paging, bindings and original numbers after trial', () => {
  const src = template();
  src.next = change(src.next, (d) => paste(d, { r: 2, c: 0 }, 'Group total\t=B1+B2'));
  const { proof, bindings } = suggest(src);
  const id = new Coordinates(src.next.layout).ref('B1', 0).cell;
  const doc = attach(mapWorkbook(src.next, bindings, ''), proof, bindings, [id]);
  expect(compareWorkbook(view(doc, 1)).filter((d) => d.critical)).toEqual([]);
  expect(
    compareWorkbook(doc, [{ id, row: [], column: [], value: '0.00' }]).filter((d) => d.critical),
  ).toEqual([]);
  expect(compareWorkbook(doc, [{ id, row: [], column: [], value: '1' }])).toContainEqual(
    expect.objectContaining({ at: 'Orders!B1', kind: 'value', critical: true }),
  );
  const grid = tabs(doc)[0].layout;
  grid.rows[0].breakAfter = true;
  grid.cells.find((c) => c.content.kind === 'formula')!.content = { kind: 'number', value: '50' };
  grid.cells.find((c) => c.content.kind === 'text')!.content = { kind: 'text', text: 'Changed' };
  doc.datasets[0].fields.shift();
  expect(compareWorkbook(doc).map((d) => d.kind)).toEqual(
    expect.arrayContaining(['breaks', 'formula', 'text', 'field']),
  );
});

const contract = JSON.parse(
  readFileSync('../platform/src/test/resources/report/v2.1/analysis-contract.json', 'utf8'),
);
it('matches the Java publication caption keys', () => {
  for (const [input, output] of contract.captions) expect(normalizeCaption(input)).toBe(output);
});

it('maps each row with multiple keys including vertically merged parent labels', () => {
  const src = template();
  const ds = src.next.datasets[0];
  ds.fields.push({ id: 'region', label: 'Region', type: 'string', nullable: false });
  src.next = change(src.next, (d) => {
    const { rows, merges } = contract.sheet;
    paste(d, { r: 0, c: 0 }, rows.map((r: string[]) => r.join('\t')).join('\n'));
    const merge = merges[0];
    d.layout.merges.push({ ...merge, anchor: new Coordinates(d.layout).ref(merge.anchor, 0).cell });
  });
  const plan = suggest(src);
  expect(plan.bindings.map((b) => b.groupMatch)).toEqual(contract.sheet.groups);
  const doc = attach(mapWorkbook(src.next, plan.bindings, ''), plan.proof, plan.bindings, []);
  expect(doc.measures).toHaveLength(3);
  expect(compareWorkbook(doc).filter((d) => d.critical)).toEqual([]);
  doc.layout.columns[1].widthMm += 2;
  doc.layout.rows[1].heightMm += 1;
  doc.layout.cells[0].format = { kind: 'currency', scale: 2 };
  expect(compareWorkbook(doc).map((x) => x.kind)).toEqual(
    expect.arrayContaining(['width', 'height', 'format']),
  );
  const m = doc.measures[0];
  if (m.kind === 'aggregate') m.groupMatch![0].value = 'South';
  expect(compareWorkbook(doc)).toContainEqual(
    expect.objectContaining({ at: 'Orders!C2', kind: 'field' }),
  );
});

it('reuses an external field mapping without adopting another report’s original numbers or locks', () => {
  const src = template();
  const plan = suggest(src, [{ tab: 0, ref: 'B2', field: 'amount', fieldType: 'decimal' }]);
  expect(plan.bindings).toContainEqual({ tab: 0, ref: 'B2', field: 'amount' });
  expect(plan.locked).toEqual([]);
  expect(plan.proof.sheets[0].checks.find((x) => x.ref === 'B2')?.original).toBe('-50');
});
