import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fetchResult } from '~/shared/services/http-client';
import { useDetailSharing } from '../useDetailSharing';

vi.mock('~/shared/services/http-client', () => ({ fetchResult: vi.fn() }));

const hooks = (extension: Record<string, unknown>) =>
  renderHook(() => useDetailSharing({
    schema: { extension } as Parameters<typeof useDetailSharing>[0]['schema'],
    recordModelCode: 'example',
    routeRecordPid: 'abc',
    token: 'test',
  }));
const api = { dataSource: { type: 'api', endpoint: '/api/example' }, skipFieldMeta: true };

beforeEach(() => {
  vi.mocked(fetchResult).mockReset().mockResolvedValue({ code: '0', data: { canManage: true } } as never);
});

it('does not probe sharing for a model-free API or an explicit opt-out', () => {
  expect(hooks(api).result.current.canManageRecordShares).toBe(false);
  expect(hooks({ showShare: false }).result.current.canManageRecordShares).toBe(false);
  expect(fetchResult).not.toHaveBeenCalled();
});

it.each([{}, { ...api, showShare: true }])('checks permissions on shareable details', async extension => {
  const { result } = hooks(extension);
  await waitFor(() => expect(result.current.canManageRecordShares).toBe(true));
  expect(fetchResult).toHaveBeenCalledWith('/api/record-share/manage-capability?resourceCode=example&recordPid=abc', expect.anything());
});

it('fails closed when the share endpoint rejects the operation', async () => {
  vi.mocked(fetchResult).mockResolvedValueOnce({ code: '403', data: { canManage: true } } as never);
  const { result } = hooks({});
  await waitFor(() => expect(fetchResult).toHaveBeenCalledOnce());
  expect(result.current.canManageRecordShares).toBe(false);
});
