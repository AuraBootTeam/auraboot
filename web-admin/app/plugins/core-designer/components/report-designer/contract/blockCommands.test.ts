import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020';
import { expect, it } from 'vitest';
import { blank } from './grid/commands';
import { makeBlock, newBlockReport } from './blockCommands';
import type { Block, Field } from './report';

const validate = new Ajv({ strict: true }).compile(
  JSON.parse(readFileSync('../platform/src/main/resources/report/v2.1/report.schema.json', 'utf8')),
);
const grid = (fields: Field[]) =>
  blank('Monthly orders', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'orders' },
    fields,
    grain: [fields[0].id],
    filters: [],
    orderBy: [],
  });
const name: Field = { id: 'region', label: 'Region', type: 'string', nullable: false };
const amount: Field = { id: 'amount', label: 'Amount', type: 'decimal', nullable: false };
it('creates all nine blocks under the shared v2.1 schema without modifying the source', () => {
  const source = grid([name, amount]);
  const doc = newBlockReport(source);
  expect(source.measures).toEqual([]);
  expect(doc.measures.map((m) => m.kind)).toEqual(['aggregate', 'countRows']);
  const kinds: Block['kind'][] = [
    'richText',
    'cards',
    'chart',
    'table',
    'groupedTable',
    'crossTab',
    'barcode',
    'watermark',
    'pageBreak',
  ];
  doc.layout.blocks = kinds.map((k) => makeBlock(doc, k));
  expect(new Set(doc.layout.blocks.map((b) => b.id)).size).toBe(kinds.length);
  expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
  expect(doc.layout.blocks[2]).toMatchObject({
    category: 'region',
    series: [{ measure: doc.measures[0].id }],
  });
});
it('uses row count for text-only datasets', () => {
  const doc = newBlockReport(grid([name]));
  expect(doc.measures).toMatchObject([{ kind: 'countRows' }]);
  expect(makeBlock(doc, 'cards')).toMatchObject({ measures: [doc.measures[0].id] });
});
it('respects the contract limit for a model with 256 numeric fields', () => {
  const doc = newBlockReport(
    grid(Array.from({ length: 256 }, (_, i) => ({ ...amount, id: 'amount' + i }))),
  );
  expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
});
it('keeps every shared column across keyed continuation tables', () => {
  const source = grid([
    name,
    ...Array.from({ length: 31 }, (_, i) => ({ ...amount, id: 'x' + i })),
  ]);
  source.datasets[0].source = { kind: 'shared', code: 'orders', version: 1 };
  const doc = newBlockReport(source);
  expect(validate(doc)).toBe(true);
  const tables = doc.layout.blocks.filter((b) => b.kind === 'table');
  expect(tables).toHaveLength(3);
  expect(tables.every((b) => b.columns[0].field === 'region' && b.columns.length <= 12)).toBe(true);
  expect(tables.flatMap((b) => b.columns.slice(1).map((c) => c.field))).toEqual(
    source.datasets[0].fields.slice(1).map((f) => f.id),
  );
});
