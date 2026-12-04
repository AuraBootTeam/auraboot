const PROCUREMENT_INGRESS = /^\/api\/open\/v1\/event-sources\/kingdee-procurement(?:-orders|-order-changes|-requisition-deletions|-order-deletions)?\/events$/;
const LANGUAGE_RANGE = /^([a-z]{2,8})(?:-[a-z0-9]{1,8})*(?:\s*;\s*q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?$/;

const INVALID_JSON = {
  'zh-CN': '请求正文不是合法的 JSON，请检查语法后重新发送。',
  'en-US': 'The request body is not valid JSON. Correct the syntax and resend the request.',
};

export function isProcurementIngress(method: string, url: string): boolean {
  return method === 'POST' && PROCUREMENT_INGRESS.test(url.split('?')[0]);
}

export function procurementInvalidJsonMessage(acceptLanguage: string | undefined): string {
  let selected: keyof typeof INVALID_JSON = 'zh-CN';
  let best = 0;
  for (const item of (acceptLanguage ?? '').toLowerCase().split(',')) {
    const range = LANGUAGE_RANGE.exec(item.trim());
    if (!range || (range[1] !== 'zh' && range[1] !== 'en')) continue;
    const weight = range[2] === undefined ? 1 : Number(range[2]);
    if (weight > best) {
      best = weight;
      selected = range[1] === 'en' ? 'en-US' : 'zh-CN';
    }
  }
  return INVALID_JSON[selected];
}
