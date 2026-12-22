import { describe, it, expect } from 'vitest';
import { formatDecimal } from './CalendarPreview';
describe('report decimals', () => {
  it('formats growth rates without binary conversion', () => {
    const format = { kind: 'percent', scale: 2 } as const;
    expect(formatDecimal('0.16504854368932038834951456310679611650', format, 'halfUp')).toBe(
      '16.50%',
    );
    expect(formatDecimal('0.2', format, 'halfUp')).toBe('20.00%');
    expect(formatDecimal(null, format, 'halfUp')).toBe('—');
  });
  it('rounds exact halves under each policy and removes negative zero', () => {
    const format = { kind: 'number', scale: 2 } as const;
    expect(formatDecimal('-0.005', format, 'halfEven')).toBe('0.00');
    expect(formatDecimal('-0.005', format, 'halfUp')).toBe('-0.01');
    expect(formatDecimal('9007199254740993.015', format, 'halfEven')).toBe('9007199254740993.02');
  });
});
