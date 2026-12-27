import { expect, it } from 'vitest';
import { packHomeData, unpackHomeData } from '../home-wire';
import type { RootLoaderData } from '../root-data';

function sample(extra: Record<string, unknown> = {}) {
  const i18n = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`key.${i}`, String(i)]));
  return { i18n: { ...i18n, ...extra }, locale: 'zh-CN' } as RootLoaderData;
}

it('restores exact messages and stable loader identity after document serialization', () => {
  const data = sample({ '': '', ['__proto__']: 'text', label: '空格\n</script> "ß" {x}' });
  const packed = packHomeData(data);
  expect(Array.isArray(packed.i18n)).toBe(true);
  expect(unpackHomeData(packed)).toBe(data);
  const wire = JSON.parse(JSON.stringify(packed));
  const decoded = unpackHomeData(wire);
  expect(decoded).toEqual(data);
  expect(unpackHomeData(wire)).toBe(decoded);
  expect(unpackHomeData(packHomeData(sample({ label: 'tenant B' }))).i18n.label).toBe('tenant B');
});

it('passes through small, nested and ambiguous bundles without losing any data', () => {
  for (const data of [
    sample({ 'k~x': 'a' }),
    sample({ x: 'a~b' }),
    sample({ x: { a: 'b' } }),
    { i18n: {} } as RootLoaderData,
  ]) {
    expect(packHomeData(data)).toBe(data);
    expect(unpackHomeData(data)).toBe(data);
  }
});

it('reuses only the frozen translation payload and keeps page state private', () => {
  const data = sample();
  Object.freeze(data.i18n);
  const another = { ...data, pendingCount: 3 };
  const first = packHomeData(data);
  const next = packHomeData(another);
  expect(first.i18n).toBe(next.i18n);
  expect(unpackHomeData(next)).toBe(another);
  expect(unpackHomeData(first)).toBe(data);
});

it('retains key order and Unicode across short, long and shared prefixes', () => {
  const prefix = 'namespace.'.repeat(10);
  const data = sample({
    [prefix]: 'a',
    [prefix + 'child']: 'b',
    'shared.😀': 'emoji',
    'shared.😄': 'emoji 2',
    shared: 'shorter',
    constructor: 'own',
    ['__proto__']: 'ordinary key',
  });
  const packed = packHomeData(data);
  expect(packed.i18n[0].length).toBeLessThan(Object.keys(data.i18n).join('~').length);
  const decoded = unpackHomeData(JSON.parse(JSON.stringify(packed)));
  expect(Object.entries(decoded.i18n)).toEqual(Object.entries(data.i18n));
});

it('supports legacy tuples and rejects corrupt references', () => {
  expect(unpackHomeData({ ...sample(), i18n: ['x~y', 'a~b'] }).i18n).toEqual({ x: 'a', y: 'b' });
  expect(() => unpackHomeData({ ...sample(), i18n: ['Bbad', 'x', 1] })).toThrow(/prefix/);
  expect(() => unpackHomeData({ ...sample(), i18n: ['Ax~By', 'x', 1] })).toThrow(/bundle/);
});

it('keeps the old tuple for data requests even after caching a document', () => {
  const data = sample();
  Object.freeze(data.i18n);
  const document = packHomeData(data);
  const navigation = packHomeData(data, false);
  expect(navigation.i18n).toEqual([Object.keys(data.i18n).join('~'), Object.values(data.i18n).join('~')]);
  expect(packHomeData(data).i18n).toBe(document.i18n);
});
