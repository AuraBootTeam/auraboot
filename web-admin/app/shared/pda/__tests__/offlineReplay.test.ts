import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const operator = '12:operator-one';
const headers = { 'X-Aura-PDA-Actor': operator, 'X-Aura-PDA-Replay': '1' };
const fetchResult = vi.hoisted(() => vi.fn());
vi.mock('~/shared/services/http-client/HttpClient', () => ({ fetchResult }));

describe('PDA replay scheduling boundary', () => {
  const listeners = new Map<string, (event: Event) => void>();
  const workerListeners = new Map<string, (event: MessageEvent) => void>();
  const controller = {};

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    listeners.clear();
    workerListeners.clear();
    fetchResult.mockReset().mockResolvedValue({ code: '0', data: { records: [] } });
    vi.stubGlobal('caches', {
      open: vi.fn().mockResolvedValue({ keys: vi.fn().mockResolvedValue([]) }),
    });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn().mockResolvedValue({}),
        controller,
        addEventListener: vi.fn((name: string, listener: (event: MessageEvent) => void) =>
          workerListeners.set(name, listener),
        ),
      },
    });
    vi.spyOn(window, 'addEventListener').mockImplementation((name, listener) => {
      if (typeof listener === 'function') listeners.set(name, listener as (event: Event) => void);
    });
  });

  it('accepts outbox notifications only from the current same-origin service worker', async () => {
    window.history.replaceState({}, '', '/inventory/pda-pick');
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    const handler = workerListeners.get('message')!;
    expect(handler).toBeTypeOf('function');
    expect(listeners.has('message')).toBe(false);
    const message = {
      origin: window.location.origin,
      source: controller,
      data: { type: 'PDA_OUTBOX_STASHED' },
    };
    for (const rejected of [
      { ...message, origin: 'https://untrusted.example' },
      { ...message, source: {} },
      { ...message, source: null },
      { ...message, data: { type: 'OTHER' } },
    ]) {
      handler(rejected as MessageEvent);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchResult).not.toHaveBeenCalled();
    }
    handler(message as MessageEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchResult).toHaveBeenCalledWith('/api/datasource/list', {
      method: 'get',
      params: { datasourceId: 'nq:inv_pda_queue_view', format: 'records', status: 'queued' },
    });
    fetchResult.mockClear();
    Object.defineProperty(navigator.serviceWorker, 'controller', { value: null });
    handler(message as MessageEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchResult).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['/quote', '/login', '/p/qo_quote_list', '/inventory/pda-pickings'])(
    'does not query an inventory model from %s',
    async (pathname) => {
      window.history.replaceState({}, '', pathname);
      const replay = await import('../offlineReplay');
      replay.startPdaOfflineShell(operator);
      await vi.advanceTimersByTimeAsync(3000);
      await replay.replayNow('manual-probe');
      expect(fetchResult).not.toHaveBeenCalled();
    },
  );

  it('sweeps on an active PDA page and stops scheduling after leaving it', async () => {
    window.history.replaceState({}, '', '/inventory/pda-pick');
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    await replay.replayNow('route-entry');
    expect(fetchResult).toHaveBeenCalledWith('/api/datasource/list', {
      method: 'get',
      params: { datasourceId: 'nq:inv_pda_queue_view', format: 'records', status: 'queued' },
    });
    fetchResult.mockClear();
    window.history.replaceState({}, '', '/p/qo_quote_list');
    listeners.get('online')?.(new Event('online'));
    await replay.replayNow('manual-probe');
    expect(fetchResult).not.toHaveBeenCalled();
  });

  it('does not schedule replay after the authenticated PDA lifecycle is suspended', async () => {
    window.history.replaceState({}, '', '/inventory/pda-putaway');
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    await replay.replayNow('route-entry');
    fetchResult.mockClear();
    replay.suspendPdaOfflineShell();
    listeners.get('online')?.(new Event('online'));
    await replay.replayNow('manual-probe');
    expect(fetchResult).not.toHaveBeenCalled();
  });

  it('leaves another operator’s device capture untouched until the creator returns', async () => {
    window.history.replaceState({}, '', '/inventory/pda-putaway');
    const owned = { actor: operator, commandCode: 'inv:pda_queue_offline', body: JSON.stringify({
      clientRequestId: 'existing-capture', payload: { inv_pq_kind: 'putaway' },
    }) };
    const cache = {
      keys: vi.fn().mockResolvedValue(['captured']),
      match: vi.fn().mockImplementation(async () => new Response(JSON.stringify(owned))),
      delete: vi.fn().mockResolvedValue(true),
    };
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) });
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell('12:operator-two');
    await replay.replayNow('new-operator');
    expect(cache.delete).not.toHaveBeenCalled();
    expect(fetchResult.mock.calls.map(call => call[0])).toEqual(['/api/datasource/list']);

    fetchResult.mockClear();
    replay.startPdaOfflineShell(operator);
    await replay.replayNow('original-operator');
    expect(fetchResult).toHaveBeenCalledWith('/api/meta/commands/execute/inv:pda_queue_offline', {
      method: 'post', headers, body: JSON.parse(owned.body),
    });
    expect(cache.delete).toHaveBeenCalledWith('captured');
  });

  it.each([
    ['0', 'inv:pda_mark_replayed'],
    ['CONFLICT', 'inv:pda_mark_rejected'],
  ])('preserves the original command identity and %s outcome', async (code, marked) => {
    window.history.replaceState({}, '', '/inventory/pda-putaway');
    const row = {
      entry_pid: 'queue-1',
      queued_at: new Date().toISOString(),
      kind: 'putaway',
      command_code: 'inv:putaway_confirm',
      target_pid: 'task-1',
      create_key: 'capture-1',
      row_version: 1,
      payload: { quantity: 2 },
    };
    fetchResult.mockImplementation(async (url: string) =>
      url.endsWith('/list')
        ? { code: '0', data: { records: [row] } }
        : url.endsWith('/inv:putaway_confirm')
          ? { code, message: 'CAS conflict', data: null }
          : { code: '0', data: null },
    );
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    await replay.replayNow('route-entry');
    expect(fetchResult).toHaveBeenCalledWith('/api/meta/commands/execute/inv:putaway_confirm', {
      method: 'post',
      headers,
      body: {
        clientRequestId: 'capture-1',
        payload: { quantity: 2 },
        targetRecordPid: 'task-1',
        operationType: 'update',
      },
    });
    expect(fetchResult).toHaveBeenCalledWith(`/api/meta/commands/execute/${marked}`, {
      method: 'post',
      headers,
      body: expect.objectContaining({
        targetRecordPid: 'queue-1',
        operationType: 'update',
      }),
    });
  });
});
