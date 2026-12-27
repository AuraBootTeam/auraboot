import { describe, it, expect } from 'vitest';
import { expiryText, remaining } from './Expiry';
describe('result deadline', () => {
  for (const hours of [1, 24, 168]) {
    it('keeps the sealed ' + hours + ' hour deadline across the year boundary', () => {
      const start = Date.parse('2025-12-31T23:50:00Z');
      const end = new Date(start + hours * 3600000).toISOString();
      expect(remaining(end, start)).toBe(hours * 3600000);
      expect(remaining(end, Date.parse(end))).toBe(0);
      expect(remaining(end, Date.parse(end) + 1)).toBe(0);
      expect(expiryText(end, 'zh-CN', 'Asia/Shanghai')).toContain('2026');
    });
  }
  it('formats the same instant in the reader zone with offset', () => {
    const v = '2024-02-29T16:00:00Z';
    expect(expiryText(v, 'en-US', 'America/New_York')).toContain('GMT-05:00');
    expect(expiryText(v, 'zh-CN', 'Asia/Shanghai')).toContain('GMT+08:00');
    expect(remaining('')).toBe(0);
  });
});
