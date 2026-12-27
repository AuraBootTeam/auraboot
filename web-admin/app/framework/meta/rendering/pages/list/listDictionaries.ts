import { internalRequest } from '~/shared/services/http-client/internal-api';
import { dictionaryData } from '~/shared/services/dict-adapter';
import type { DictItem } from './listPageTypes';

const indexes = new WeakMap<DictItem[], Map<string, DictItem>>();

export function findListDictionaryItem(items: DictItem[], value: unknown) {
  let index = indexes.get(items);
  if (!index) {
    index = new Map();
    for (const item of items) {
      const key = String(item.value);
      if (!index.has(key)) index.set(key, item);
    }
    indexes.set(items, index);
  }
  return index.get(String(value));
}

export function initialDictionaries(
  codes: string[],
  initial?: import('~/framework/meta/hooks/useSchemaLoader').InitialListPage['dictionaries'],
) {
  const data = new Map<string, DictItem[]>();
  for (const entry of initial ?? []) {
    if (entry.code && codes.includes(entry.code) && entry.success !== false && entry.items) {
      data.set(entry.code, dictionaryData(entry).items);
    }
  }
  return data;
}

export async function loadListDictionaries(
  codes: string[],
  token?: string,
  initial?: import('~/framework/meta/hooks/useSchemaLoader').InitialListPage['dictionaries'],
) {
  const options = { token };
  const data = initialDictionaries(codes, initial);
  const unique = [...new Set(codes)].filter((code) => !data.has(code));
  if (unique.length > 1) {
    try {
      const result = await internalRequest('post', '/api/meta/dict/data/batch', {
        body: unique.map((code) => ({ code, versionStrategy: 'latest' })),
        options,
      });
      if (result.code === '0') {
        for (const entry of result.data ?? []) {
          if (entry.code && unique.includes(entry.code) && entry.success !== false && entry.items) {
            data.set(entry.code, dictionaryData(entry).items);
          }
        }
      }
    } catch {
      // Older servers may only expose single dictionary reads.
    }
  }
  await Promise.all(
    unique
      .filter((code) => !data.has(code))
      .map(async (code) => {
        try {
          const result = await internalRequest('get', '/api/meta/dict/by-code/{code}/data', {
            path: { code },
            options,
          });
          if (result.code === '0' && result.data) data.set(code, dictionaryData(result.data).items);
        } catch (error) {
          console.error(`[ListPageContent] Failed to load dict: ${code}`, error);
        }
      }),
  );
  return data;
}
