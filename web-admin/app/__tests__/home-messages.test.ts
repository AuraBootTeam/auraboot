import { createHash, webcrypto } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { homeDocument } from '../home-messages.server';
import { restoreHomeMessages } from '../home-messages';
import { unpackHomeData } from '../home-wire';
import type { RootLoaderData } from '../root-data';

const data = { locale: 'zh-CN', i18n: Object.freeze({ hello: '你好' }) } as unknown as RootLoaderData;
const raw = JSON.stringify(data.i18n);
const digest = createHash('sha256').update(raw).digest('hex');
const request = (path = '/home') => new Request('https://example.org' + path, {
  headers: { cookie: 'x=1; ab_home_dict=' + digest },
});

it('requires the current frozen dictionary and respects cache repair', () => {
  const wire = homeDocument(data, request());
  expect(wire.i18n).toEqual({});
  expect(unpackHomeData(wire).i18n).toBe(data.i18n);
  expect(homeDocument(data, request('/home?_fullMessages=1')).i18n).toBe(data.i18n);
  for (const i18n of [{ ...data.i18n }, Object.freeze({ hello: 'new tenant' })]) {
    expect(homeDocument({ ...data, i18n }, request()).i18n).toBe(i18n);
  }
});

it('validates a single snapshot before hydration, even when another tab replaces storage', async () => {
  vi.stubGlobal('crypto', webcrypto);
  let value: string | null = null;
  vi.stubGlobal('localStorage', { getItem: () => value });
  try {
    const wire = JSON.parse(JSON.stringify(homeDocument(data, request())));
    expect(await restoreHomeMessages(data.locale, digest)).toBe(false);
    value = '{"hello":"other tenant"}';
    expect(await restoreHomeMessages(data.locale, digest)).toBe(false);
    value = raw;
    expect(await restoreHomeMessages(data.locale, digest)).toBe(true);
    value = null;
    expect(unpackHomeData(wire).i18n).toEqual(data.i18n);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not restore a different tenant or a legacy entry even with the same digest', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const values = new Map([['i18n_cache_zh-CN', raw], ['i18n_cache_v2:tenant-A:zh-CN', raw]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) });
  try {
    expect(await restoreHomeMessages(data.locale, digest, 'tenant-B')).toBe(false);
    expect(await restoreHomeMessages(data.locale, digest, 'tenant-A')).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
