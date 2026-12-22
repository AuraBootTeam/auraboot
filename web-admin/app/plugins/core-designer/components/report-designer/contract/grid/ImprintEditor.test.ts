import { it, expect } from 'vitest';
import type { Page, Imprint } from '../report';
import { blank, change, write } from './commands';
import {
  updatePaper,
  calibrationStock,
  paperSize,
  placementError,
  parseProfiles,
} from './ImprintEditor';
const page = { paper: { kind: 'standard', size: 'A4' }, orientation: 'portrait' } as Page;
const field = { cell: 'a', x: 0, y: 0, width: 500, height: 60 };
const form: Imprint = {
  dx: 0,
  dy: 0,
  printImage: false,
  fields: [field, { ...field, cell: 'b', x: 500 }],
};
it('allows touching fields but rejects even 0.1 mm of overlap', () => {
  expect(placementError(form, page)).toBeUndefined();
  expect(placementError({ ...form, fields: [field, { ...field, cell: 'b', x: 499 }] }, page)).toBe(
    'overlap',
  );
});
it('checks edges after calibration and rotation', () => {
  const landscape = { ...page, orientation: 'landscape' } as Page;
  expect(paperSize(landscape)).toEqual([297, 210]);
  expect(placementError({ ...form, dx: -1 }, page)).toBe('bounds');
  const edge = { ...form, fields: [{ ...field, y: 2040 }] };
  expect(placementError(edge, landscape)).toBeUndefined();
  expect(placementError({ ...edge, dy: 1 }, landscape)).toBe('bounds');
});

it('only accepts finite bounded offsets in tenths of a millimetre', () => {
  const good = { name: 'office', dx: 200, dy: -200 };
  expect(
    parseProfiles(JSON.stringify([good, { ...good, dy: -201 }, { ...good, dx: 0.8 }, null])),
  ).toEqual([good]);
  expect(parseProfiles(null)).toEqual([]);
});

it('isolates equal-sized custom media and resets only the applied offsets when the stock changes', () => {
  const original = blank('Purchase', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'orders' },
    fields: [{ id: 'amount', type: 'decimal', nullable: false, label: 'Amount' }],
    grain: ['amount'],
    filters: [],
    orderBy: [],
  });
  for (const [c, f] of form.fields.entries()) {
    write(original.layout, { r: 0, c }, { kind: 'text', text: f.cell }).id = f.cell;
  }
  original.layout.imprint = { ...form, dx: 11, dy: 3 };
  const limited = change(original, updatePaper({ maxDataRows: 3 }));
  expect(limited.layout.imprint).toEqual(original.layout.imprint);
  const custom = change(
    limited,
    updatePaper({ paper: { kind: 'custom', widthMm: 210, heightMm: 297 } }),
  );
  expect(paperSize(custom.page)).toEqual(paperSize(limited.page));
  expect(calibrationStock(custom.page)).not.toBe(calibrationStock(limited.page));
  expect(custom.layout.imprint).toEqual(form);
  expect(limited.layout.imprint?.dx).toBe(11);
  const portrait = change(limited, updatePaper({ orientation: 'portrait' }));
  expect(portrait.layout.imprint).toEqual(form);
});
