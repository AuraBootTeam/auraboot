import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DataSourceManager } from '../../runtime/data-pipeline/DataSourceManager';
import { createExpressionContext } from '../../runtime/expression/context';
import { fetchResult } from '~/shared/services/http-client';
import { useDataSync } from '../useDataSync';

vi.mock('~/contexts/AuthContext', () => ({ useUser: () => ({ user: { pid: 'actor' } }) }));
vi.mock('~/shared/services/http-client', () => ({ fetchResult: vi.fn(async () => ({})) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('waits for a matching inline source in create mode and resubscribes after reconnect', () => {
  vi.useFakeTimers();
  vi.stubGlobal('__auraSSEConnectionId', 7);
  const manager = new DataSourceManager(createExpressionContext());
  const reload = vi.spyOn(manager, 'reload');
  const { unmount } = renderHook(() => useDataSync(manager, new Set(['orders']), true));
  const config = { type: 'api' as const, endpoint: '/api/options', autoFetch: false };
  manager.registerWithModel('other', config, 'customers');
  window.dispatchEvent(new Event('aura:sse-connected'));
  expect(fetchResult).not.toHaveBeenCalled();
  manager.registerWithModel('choice', config, 'orders');
  manager.registerWithModel('choice2', config, 'orders');
  expect(fetchResult).toHaveBeenCalledTimes(1);
  expect(fetchResult).toHaveBeenCalledWith('/api/data-sync/subscribe',
    { method: 'post', params: { connectionId: 7, modelCodes: ['orders'] } });
  window.dispatchEvent(new Event('aura:sse-connected'));
  expect(fetchResult).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new CustomEvent('aura:data-changed', { detail: { modelCode: 'orders' } }));
  vi.advanceTimersByTime(500);
  expect(reload).toHaveBeenCalledWith(['choice', 'choice2']);
  manager.unregister('choice');
  manager.unregister('choice2');
  window.dispatchEvent(new Event('aura:sse-connected'));
  expect(vi.mocked(fetchResult).mock.calls.filter(([path]) => path === '/api/data-sync/subscribe')).toHaveLength(2);
  vi.mocked(fetchResult).mockClear();
  unmount();
  window.dispatchEvent(new Event('aura:sse-connected'));
  expect(fetchResult).not.toHaveBeenCalled();
});

it('cleans up a pending create subscription and keeps ordinary pages eager', () => {
  vi.stubGlobal('__auraSSEConnectionId', 8);
  const manager = new DataSourceManager(createExpressionContext());
  const empty = renderHook(() => useDataSync(manager, new Set(['orders']), true));
  empty.unmount();
  manager.registerWithModel('choice', { type: 'api', endpoint: '/api/orders', autoFetch: false }, 'orders');
  expect(fetchResult).not.toHaveBeenCalled();
  renderHook(() => useDataSync(manager, new Set(['customers'])));
  expect(fetchResult).toHaveBeenCalledTimes(1);
});

it('retries unconfirmed subscriptions but cancels old retries on replacement or unmount', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__auraSSEConnectionId', 10);
  const manager = new DataSourceManager(createExpressionContext());
  vi.mocked(fetchResult).mockRejectedValueOnce(new Error('unavailable'))
    .mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('unavailable'));
  const { unmount } = renderHook(() => useDataSync(manager, new Set(['orders'])));
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchResult).toHaveBeenCalledTimes(2);
  vi.stubGlobal('__auraSSEConnectionId', 11);
  window.dispatchEvent(new Event('aura:sse-connected'));
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchResult).toHaveBeenCalledTimes(4);
  expect(fetchResult).toHaveBeenLastCalledWith('/api/data-sync/subscribe',
    { method: 'post', params: { connectionId: 11, modelCodes: ['orders'] } });
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchResult).toHaveBeenCalledTimes(4);
  vi.mocked(fetchResult).mockRejectedValueOnce(new Error('unavailable'));
  window.dispatchEvent(new Event('aura:sse-connected'));
  await vi.advanceTimersByTimeAsync(0);
  unmount();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchResult).toHaveBeenCalledTimes(5);
});

it('does not retry a rejected subscription', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__auraSSEConnectionId', 12);
  vi.mocked(fetchResult).mockResolvedValueOnce({
    code: '403', success: false, httpStatus: 403, message: 'denied', desc: '', data: null,
  });
  const manager = new DataSourceManager(createExpressionContext());
  const { unmount } = renderHook(() => useDataSync(manager, new Set(['orders'])));
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetchResult).toHaveBeenCalledTimes(1);
  unmount();
});
