import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useDetailRecord } from './useDetailRecord';

const language = vi.hoisted(() => ({ locale: 'zh-CN' }));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => language }));
vi.mock('./detailRecordRequests', () => ({
  shouldSkipDetailModelFieldMeta: () => true,
  fetchDetailRecord: async () => ({ data: { pid: 'order' } }),
  isSuccessfulDetailResult: () => true,
  unwrapDetailRecord: (data: unknown) => data,
  loadDetailRecordRefreshSnapshot: async () => null,
}));

it.each([
  ['zh-CN', '详情刷新失败，当前仍显示上次读取的数据。'],
  ['en-US', 'Refresh failed. The last saved view is still displayed.'],
])('rejects incomplete refresh in %s without replacing the last snapshot', async (locale, message) => {
  language.locale = locale;
  const setRecordData = vi.fn();
  const setRawData = vi.fn();
  const args = {
    routeRecordPid: 'order',
    recordModelCode: 'sample',
    schema: {},
    location: { search: '' },
    rawData: { pid: 'order' },
    setRecordData,
    setRawData,
    setRecordLoading: vi.fn(),
    setRecordError: vi.fn(),
    setRecordAccessDenied: vi.fn(),
    setRecordNotFound: vi.fn(),
  } as unknown as Parameters<typeof useDetailRecord>[0];
  const { result } = renderHook(() => useDetailRecord(args));
  await waitFor(() => expect(setRecordData).toHaveBeenCalledWith({ pid: 'order' }));
  setRecordData.mockClear();
  setRawData.mockClear();
  await expect(result.current.reloadRecordStrict()).rejects.toThrow(message);
  expect(setRecordData).not.toHaveBeenCalled();
  expect(setRawData).not.toHaveBeenCalled();
});
