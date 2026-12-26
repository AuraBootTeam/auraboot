import { expect, it } from 'vitest';
import { businessDay, resolvePeriod, type BusinessPeriod } from './businessPeriod';

const leap: BusinessPeriod = {
  unit: 'month',
  firstMonth: 4,
  zone: 'Asia/Shanghai',
  anchor: '2024-02-29',
};
it('resolves month ends, fiscal years and retail weeks without browser offsets', () => {
  expect(resolvePeriod(leap)).toMatchObject({ start: '2024-02-01', end: '2024-02-29' });
  expect(resolvePeriod({ ...leap, unit: 'fiscalYear' })).toMatchObject({
    start: '2023-04-01',
    end: '2024-03-31',
  });
  const span = resolvePeriod({ ...leap, unit: 'fiscal445' })!;
  expect(span.start <= leap.anchor && span.end >= leap.anchor).toBe(true);
  expect([28, 35, 42]).toContain(1 + (Date.parse(span.end) - Date.parse(span.start)) / 86400000);
});
it('anchors the same instant in the selected business zone', () => {
  const now = new Date('2025-01-01T00:30:00Z');
  expect(businessDay('America/New_York', now)).toBe('2024-12-31');
  expect(businessDay('Asia/Tokyo', now)).toBe('2025-01-01');
});
it('rejects stale or malformed navigation state', () => {
  for (const change of [
    { zone: 'Unknown/Zone' },
    { anchor: '2023-02-29' },
    { firstMonth: 13 },
    { anchor: '' },
  ]) {
    expect(resolvePeriod({ ...leap, ...change })).toBeUndefined();
  }
});
