import { expect, it } from 'vitest';
import { previewCells, uniqueParent } from '../RelatedPreview';

const parent = {
  code: 'owner',
  visible: true,
  dataType: 'reference',
  refTarget: { targetEntity: 'customer', valueField: 'pid' },
};
it('accepts only unambiguous visible PID references', () => {
  expect(uniqueParent([parent], 'customer')).toBe('owner');
  expect(uniqueParent([parent, parent], 'customer')).toBeUndefined();
  expect(uniqueParent([{ ...parent, visible: false }], 'customer')).toBeUndefined();
  expect(
    uniqueParent(
      [{ ...parent, refTarget: { targetEntity: 'customer', valueField: 'name' } }],
      'customer',
    ),
  ).toBeUndefined();
});
it('never falls back to raw reference values or hidden fields', () => {
  const field = { code: 'note', visible: true, dataType: 'string', displayName: 'Note' };
  const row = { note: 'Stable', owner: 'secret' };
  expect(previewCells([parent, field], 'other', row, 'en')).toEqual([
    { code: 'note', label: 'Note', text: 'Stable' },
  ]);
  expect(previewCells([{ ...field, visible: false }], 'other', row, 'en')).toEqual([]);
  expect(previewCells([{ ...field, feature: { sensitive: true } }], 'other', row, 'en')).toEqual(
    [],
  );
});
