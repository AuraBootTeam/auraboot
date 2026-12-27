import { afterEach, expect, it, vi } from 'vitest';
import { downloadListExport } from '../downloadListExport';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps selection, filters and keyword in the export request and removes the link', async () => {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) =>
    Response.json({ code: '0', data: { downloadUrl: '/files/a' } }),
  );
  vi.stubGlobal('fetch', fetch);
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const filters = [{ field: 'pid', operator: 'NOT_IN', value: ['skip'] }];
  await downloadListExport('orders', 'xlsx', filters, 'filtered', ' abc ');
  await downloadListExport('orders', 'csv', undefined, 'selected', '', ['one']);
  expect(fetch.mock.calls[0][0]).toBe('/api/dynamic/orders/export');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    format: 'excel',
    scope: 'filtered',
    keyword: 'abc',
    conditions: filters,
  });
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
    format: 'csv',
    scope: 'selected',
    selectedPids: ['one'],
  });
  expect(click).toHaveBeenCalledTimes(2);
  expect(document.querySelector('a[download]')).toBeNull();
});

it('rejects a failed export without starting a download', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: '1', desc: 'Denied' })));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  await expect(downloadListExport('orders', 'csv', undefined, 'filtered', '')).rejects.toThrow(
    'Denied',
  );
  expect(click).not.toHaveBeenCalled();
});
