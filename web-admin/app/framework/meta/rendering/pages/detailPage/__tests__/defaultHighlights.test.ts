import { expect, it } from 'vitest';
import type { FieldConfig } from '~/framework/meta/schemas/types';
import { defaultHighlights } from '../defaultHighlights';

const fields = ['string', 'string', 'integer', 'date', 'date', 'string'].map((dataType, i) =>
  ({ field: String(i), dataType, layout: { colSpan: 6, rowSpan: 1 } } as FieldConfig));

it('recognizes generated grid defaults without promoting audit or dictionary fields', () => {
  const audit = { ...fields[3], field: 'created_at' };
  const choice = { ...fields[2], field: 'kind', dictCode: 'category' };
  expect(defaultHighlights([...fields, audit, choice])).toEqual(fields.slice(2, 5));
});
it('leaves short, custom, conditional and metric-heavy sections in source order', () => {
  expect(defaultHighlights(fields.slice(1))).toEqual([]);
  expect(defaultHighlights([...fields, { ...fields[0], visibleWhen: 'flag' }])).toEqual([]);
  expect(defaultHighlights([...fields, { ...fields[0], layout: { colSpan: 12 } }])).toEqual([]);
  expect(defaultHighlights([...fields, ...fields.slice(2, 5)])).toEqual([]);
});

it('keeps date and number summaries when a generated long field occupies the full row', () => {
  const text = { ...fields[0], dataType: 'text', layout: { colSpan: 12, rowSpan: 1 } };
  expect(defaultHighlights([...fields, text])).toEqual(fields.slice(2, 5));
  expect(defaultHighlights([...fields, { ...text, layout: { colSpan: 12, rowSpan: 2 } }])).toEqual([]);
});
