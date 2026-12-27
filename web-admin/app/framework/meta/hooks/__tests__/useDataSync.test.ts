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
