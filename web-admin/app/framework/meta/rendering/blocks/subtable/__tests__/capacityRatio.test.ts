import { expect, it } from 'vitest';
import { capacityRatio } from '../capacityRatio';

it('keeps overages in the label while clamping the painted track', () => {
  expect(capacityRatio('120000', 128000)).toEqual({ ratio: 0.9375, width: '93.75%' });
  expect(capacityRatio(120, 100)).toEqual({ ratio: 1.2, width: '100%' });
  expect(capacityRatio(0, 100)).toEqual({ ratio: 0, width: '0%' });
});
it('does not invent zero usage or a positive limit', () => {
  for (const invalid of [null, undefined, ' ', NaN, false, Infinity, -1]) {
    expect(capacityRatio(invalid, 10)).toBeNull();
  }
  for (const limit of [0, -1, Infinity, NaN]) expect(capacityRatio(5, limit)).toBeNull();
});
