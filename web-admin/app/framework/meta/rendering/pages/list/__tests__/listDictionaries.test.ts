import { expect, it, vi } from 'vitest';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { findListDictionaryItem, loadListDictionaries } from '../listDictionaries';

vi.mock('~/shared/services/http-client/internal-api', () => ({ internalRequest: vi.fn() }));

it('indexes values once and preserves first match for duplicate values', () => {
  const items = [
    { value: '1', label: 'first' },
    { value: '1', label: 'second' },
  ];
  expect(findListDictionaryItem(items, 1)).toBe(items[0]);
  expect(findListDictionaryItem(items, 'missing')).toBeUndefined();
});

it('batches distinct codes and only retries missing results', async () => {
  const request = vi.mocked(internalRequest);
  request
    .mockResolvedValueOnce({ code: '0', data: [{ code: 'b', items: [] }] } as never)
    .mockResolvedValueOnce({ code: '0', data: { items: [] } } as never);
  const data = await loadListDictionaries(['a', 'b', 'a']);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(
    'get',
    expect.any(String),
    expect.objectContaining({ path: { code: 'a' } }),
  );
  expect(data.size).toBe(2);
});
