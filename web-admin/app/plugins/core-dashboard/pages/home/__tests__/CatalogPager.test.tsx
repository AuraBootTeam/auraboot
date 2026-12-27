import { renderHook, act, waitFor } from '@testing-library/react';
import { it, vi, expect, beforeEach } from 'vitest';
import { useCatalogPage } from '../CatalogPager';
const read = vi.hoisted(() => vi.fn());
vi.mock(
  '~/plugins/core-designer/components/report-designer/services/reportDesignerService',
  () => ({ request: read }),
);
beforeEach(() => read.mockReset());
it('uses a single request to restore a deep cursor, then discards it on conflict', async () => {
  const remember = {
    current: {
      query: '',
      filter: 'all',
      trail: ['', ...Array.from({ length: 19 }, (_, i) => 'key' + i)],
    },
  };
  read
    .mockResolvedValueOnce({ items: ['ok'], next: 'last' })
    .mockRejectedValueOnce({ status: 409 })
    .mockResolvedValueOnce({ items: ['updated'] });
  const hook = renderHook(() => useCatalogPage<string>('/page', 8, remember));
  await waitFor(() => expect(hook.result.current.pager.page).toBe(20));
  await waitFor(() => expect(hook.result.current.data?.items).toEqual(['ok']));
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][0]).toContain('cursor=key18');
  act(() => hook.result.current.pager.next!());
  expect(hook.result.current.data).toBeUndefined();
  await waitFor(() => expect(hook.result.current.data?.items).toEqual(['updated']));
  expect(hook.result.current.pager.changed).toBe(true);
  expect(remember.current.trail).toEqual(['']);
  hook.unmount();
});
it('ignores late responses and clears unauthorized results', async () => {
  let resolve!: (value: unknown) => void;
  read
    .mockReturnValueOnce(new Promise((r) => (resolve = r)))
    .mockResolvedValueOnce({ items: ['visible'] })
    .mockRejectedValueOnce({ status: 403 });
  const hook = renderHook(() => useCatalogPage<string>('/page', 8));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  act(() => hook.result.current.search('new'));
  await waitFor(() => expect(hook.result.current.data?.items).toEqual(['visible']));
  await act(async () => resolve({ items: ['old'] }));
  expect(hook.result.current.data?.items).toEqual(['visible']);
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(hook.result.current.failed).toBe(true));
  expect(hook.result.current.data).toBeUndefined();
  hook.unmount();
});
