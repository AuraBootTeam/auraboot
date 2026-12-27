import { beforeEach, expect, it, vi } from 'vitest';
import { fetchResult } from '~/shared/services/http-client';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { createExpressionContext } from '../../expression/context';
import { DataSourceManager } from '../DataSourceManager';

vi.mock('~/shared/services/http-client', () => ({ fetchResult: vi.fn() }));
vi.mock('~/shared/services/http-client/internal-api', () => ({ internalRequest: vi.fn() }));

const items = [{ value: 'one', label: 'One' }];
function page() {
  const manager = new DataSourceManager(createExpressionContext());
  for (const code of ['a', 'b']) {
    manager.register(code, {
      type: 'api', method: 'get', endpoint: '/api/meta/dict/by-code/' + code + '/data',
      autoFetch: false, adaptor: 'dictData',
    });
  }
  return manager;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchResult).mockResolvedValue({ code: '0', data: { items } } as never);
});

it('batches a mounting wave and only retries missing dictionaries', async () => {
  const manager = page();
  vi.mocked(internalRequest).mockResolvedValueOnce({
    code: '0', data: [{ code: 'a', items: [] }, { code: 'b', success: false }],
  } as never);
  expect(await Promise.all([manager.fetch('a'), manager.fetch('b')])).toEqual([[], items]);
  expect(internalRequest).toHaveBeenCalledTimes(1);
  expect(fetchResult).toHaveBeenCalledTimes(1);
  expect(fetchResult).toHaveBeenCalledWith('/api/meta/dict/by-code/b/data', expect.anything());
});

it('never joins pages, explicit refreshes, or parameterized reads', async () => {
  const manager = page();
  await Promise.all([manager.fetch('a'), page().fetch('b')]);
  await Promise.all([manager.fetch('a', undefined, { force: true }), manager.fetch('b', { version: 2 })]);
  expect(internalRequest).not.toHaveBeenCalled();
  expect(fetchResult).toHaveBeenCalledTimes(4);
});

it('restores individual reads if the batch fails', async () => {
  const manager = page();
  vi.mocked(internalRequest).mockRejectedValueOnce(new Error('batch unavailable'));
  expect(await Promise.all([manager.fetch('a'), manager.fetch('b')])).toEqual([items, items]);
  expect(fetchResult).toHaveBeenCalledTimes(2);
});
