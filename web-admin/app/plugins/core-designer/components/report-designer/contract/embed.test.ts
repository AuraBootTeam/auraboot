import { expect, test } from 'vitest';
import { routeValues } from './embed';
const fields = [
  { id: 'record', required: true, kind: 'text', multiple: false },
  { id: 'range', required: false, kind: 'dateRange', multiple: false },
];
const read = (source: string) => routeValues({ binding: 'scope', fields }, source);
test('only supplied route fields with declared shapes reach the reader', () => {
  expect(read('{"record":"east"}')).toEqual({ record: 'east' });
  for (const source of [
    '{}',
    '[]',
    'null',
    '{"record":1}',
    '{"record":"x","__proto__":{}}',
    '{"record":"x","user":"y"}',
    '{"record":"x","range":{"start":"2026-02-30","end":"2026-04-30"}}',
  ])
    expect(() => read(source)).toThrow();
});
