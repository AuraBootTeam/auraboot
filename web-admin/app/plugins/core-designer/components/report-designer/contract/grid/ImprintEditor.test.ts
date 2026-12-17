import { it, expect } from 'vitest';
import type { Page, Imprint } from '../report';
import { paperSize, placementError } from './ImprintEditor';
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
