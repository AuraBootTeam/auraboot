import { describe, expect, it } from 'vitest';
import { isProcurementIngress, procurementInvalidJsonMessage } from '../procurement-ingress-language';

describe('procurement ingress language', () => {
  it('limits localization to the five procurement POST paths', () => {
    const base = '/api/open/v1/event-sources/kingdee-procurement';
    for (const suffix of ['', '-orders', '-order-changes', '-requisition-deletions', '-order-deletions']) {
      expect(isProcurementIngress('POST', `${base}${suffix}/events?locale=en`)).toBe(true);
    }
    expect(isProcurementIngress('GET', `${base}/events`)).toBe(false);
    expect(isProcurementIngress('POST', `${base}-another/events`)).toBe(false);
  });

  it('matches weighted ranges and uses Chinese when no supported preference exists', () => {
    const chinese = '请求正文不是合法的 JSON，请检查语法后重新发送。';
    const english = 'The request body is not valid JSON. Correct the syntax and resend the request.';
    expect(procurementInvalidJsonMessage(undefined)).toBe(chinese);
    expect(procurementInvalidJsonMessage('fr-FR')).toBe(chinese);
    expect(procurementInvalidJsonMessage('en;q=0, fr-FR')).toBe(chinese);
    expect(procurementInvalidJsonMessage('fr-FR, zh-CN;q=0.3, EN-GB;q=0.8')).toBe(english);
    expect(procurementInvalidJsonMessage('en;q=0.4,zh;q=0.9')).toBe(chinese);
  });
});
