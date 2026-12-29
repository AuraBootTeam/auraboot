import { expect, it } from 'vitest';
import { expression } from '../../src/validation/expression.js';
function check(source: string, kind = 'number') {
  const errors: string[] = [];
  expression(
    source,
    (key) =>
      key === 'qty' ? { kind: 'number', optional: true } : key === 'price' ? { kind: 'number' } : undefined,
    { kind },
    (code, msg) => errors.push(code + ' ' + msg),
  );
  return errors;
}
it.each([
  "(#payload['qty'] ?: 0) * price",
  '#qty != null ? qty * #payload.price : 0',
  'qty == null ? 0 : qty * price',
  'price + 0.5',
])('parses %s', (s) => expect(check(s)).toEqual([]));
it('narrows in a guard', () => expect(check('qty != null && qty > 0', 'boolean')).toEqual([]));
it.each([
  ['qty * price', 'NULL', 4],
  ['price / 0', 'TYPE', 6],
  ['price * true', 'TYPE', 6],
  ["'amount'", 'TYPE', 0],
  ['#max(price)', 'FUNCTION', 0],
  ['price.toString()', 'FUNCTION', 0],
  ['#payload.missing', 'S-FIELD-SCOPE', 0],
  ['price +', 'S-EXPRESSION ', 7],
])('locates %s', (s, tag, pos) => {
  const [err] = check(s);
  expect(err).toContain(tag);
  expect(err).toContain('offset ' + pos);
});
