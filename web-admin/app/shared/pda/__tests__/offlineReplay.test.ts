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

  it.each([true, false])('refreshes receipt views once only after acknowledgement (%s)', async (ack) => {
    window.history.replaceState({}, '', '/inventory/pda-receive');
    const records = ['first', 'second'].map(id => ({
      entry_pid: 'queue-' + id, queued_at: new Date().toISOString(), kind: 'pick',
      command_code: 'inv:confirm_warehouse_in', target_pid: id, create_key: id, row_version: 1,
      payload: { $pda: { clientRequestId: id, targetRecordPid: id, payload: {}, expectedVersion: 1 } },
    }));
    fetchResult.mockImplementation(async (url: string) => {
      if (url.endsWith('/list')) return { code: '0', data: { records } };
      return { code: !ack && url.endsWith('/inv:pda_mark_replayed') ? '503' : '0', data: null };
    });
    const changes = vi.fn();
    const { subscribeNamedQueryChanges } = await import('~/shared/services/namedQueryChanges');
    const unsubscribe = subscribeNamedQueryChanges(changes);
    try {
      const replay = await import('../offlineReplay');
      replay.startPdaOfflineShell(operator);
      await replay.replayNow('route-entry');
      expect(fetchResult).toHaveBeenCalledTimes(5);
      expect(changes).toHaveBeenCalledTimes(ack ? 1 : 0);
      if (ack) expect(changes).toHaveBeenCalledWith(new Set([
        'inv_pda_queue_view', 'inv_pda_home_summary', 'inv_pda_task_home',
        'inv_pda_receive_view', 'inv_arrival_putaway_lines',
      ]));
    } finally {
      unsubscribe();
    }
  });

  it('only retries intact original count snapshots for a counter and publishes the acknowledged target', async () => {
    window.history.replaceState({}, '', '/inventory/pda-stockcheck');
    const original = { clientRequestId: 'captured', targetRecordPid: 'check', payload: { countedQty: 6 } };
    const row = {
      entry_pid: 'q', queued_at: new Date().toISOString(), kind: 'stockcheck',
      command_code: 'inv:record_blind_stock_count', target_pid: 'check', create_key: 'server-key', row_version: 1,
      payload: JSON.stringify({ $pda: original }),
    };
    const records = [row, { ...row, payload: '{}' }, { ...row, command_code: 'inv:putaway_confirm' }];
    fetchResult.mockResolvedValueOnce({ code: '0', data: { records } });
    const changes = vi.fn();
    const { subscribeRecordReplay } = await import('~/shared/services/recordReplay');
    const unsubscribe = subscribeRecordReplay(changes);
    try {
      const replay = await import('../offlineReplay');
      replay.startPdaOfflineShell(operator, 'count');
      await replay.replayNow('route-entry');
      expect(fetchResult.mock.calls.map(([url]) => url)).toEqual([
        '/api/datasource/list', '/api/meta/commands/execute/inv:record_blind_stock_count',
        '/api/meta/commands/execute/inv:pda_count_replayed',
      ]);
      expect(fetchResult.mock.calls[0][1].params.datasourceId).toBe('nq:inv_pda_count_queue');
      expect(fetchResult.mock.calls[1][1].body).toEqual(original);
      expect(changes).toHaveBeenCalledWith(new Set(['check']));
    } finally {
      unsubscribe();
    }
  });

  it('defers startup and reconnect reads for one minute after a queue throttle', async () => {
    window.history.replaceState({}, '', '/inventory/pda-tasks');
    const replay = await import('../offlineReplay');
    const status = replay.startPdaOfflineShell(operator);
    fetchResult.mockResolvedValueOnce({ code: '429', message: 'Wait one minute' });
    await replay.replayNow('route-entry');
    await vi.advanceTimersByTimeAsync(59_999);
    await replay.replayNow('online-event');
    expect(status.lastError).toBe('Wait one minute');
    expect(fetchResult).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchResult.mock.calls.map(call => call[0])).toEqual(['/api/datasource/list', '/api/datasource/list']);
    expect(status.lastError).toBeNull();
  });

  it('keeps a failed server move ahead of later captures and retries the same identity', async () => {
    window.history.replaceState({}, '', '/inventory/pda-putaway');
    const replay = await import('../offlineReplay');
    const status = replay.startPdaOfflineShell(operator);
    const records = ['a', 'b'].map(key => ({
      entry_pid: key, queued_at: new Date().toISOString(), kind: 'putaway', command_code: 'inv:putaway_confirm',
      target_pid: key, create_key: key, row_version: 1,
      payload: { $pda: { targetRecordPid: key, clientRequestId: key, expectedVersion: 2, payload: { quantity: 1 } } },
    }));
    const moves: string[] = [];
    fetchResult.mockImplementation(async (url: string, options) => {
      if (url.endsWith('/list')) return { code: '0', data: { records } };
      if (url.endsWith('/inv:putaway_confirm')) {
        moves.push(options.body.clientRequestId);
        if (moves.length === 1) return { code: '1', httpStatus: 500 };
      }
      return { code: '0' };
    });
    await replay.replayNow('route-entry');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(moves).toEqual(['a']);
    expect(status.lastError).toMatch(/minute|分钟/);
    await vi.advanceTimersByTimeAsync(1);
    expect(moves).toEqual(['a', 'a', 'b']);
    expect(status.lastError).toBeNull();
    expect(fetchResult.mock.calls.some(([url]) => url.endsWith('/inv:pda_mark_rejected'))).toBe(false);
  });

  it('restores only the remaining delay on reload, without persisting diagnostics', async () => {
    window.history.replaceState({}, '', '/inventory/pda-tasks');
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    fetchResult.mockResolvedValueOnce({ code: '429', message: 'private detail' });
    await replay.replayNow('route-entry');
    expect(sessionStorage.getItem('pda-replay-retry')).not.toContain('private detail');
    const issued = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(issued + 10_000);
    vi.resetModules();
    const next = await import('../offlineReplay');
    next.startPdaOfflineShell(operator);
    await next.replayNow('route-entry');
    await vi.advanceTimersByTimeAsync(49_999);
    expect(fetchResult).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchResult).toHaveBeenCalledTimes(2);
  });

  it('does not run an old operator’s delayed retry after a session switch', async () => {
    window.history.replaceState({}, '', '/inventory/pda-tasks');
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    fetchResult.mockResolvedValueOnce({ code: '429', message: 'Wait one minute' });
    await replay.replayNow('route-entry');
    await vi.advanceTimersByTimeAsync(3001);
    replay.suspendPdaOfflineShell();
    const status = replay.startPdaOfflineShell('12:operator-two');
    await replay.replayNow('route-entry');
    expect(status.lastError).toBeNull();
    expect(fetchResult).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchResult).toHaveBeenCalledTimes(2);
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
    sessionStorage.removeItem('pda-replay-retry');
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

  it('requires an original versioned move on the PDA detail and skips incomplete captures', async () => {
    window.history.replaceState({}, '', '/p/inv_replenishment/view/header?pda=replenishment');
    const body = {
      clientRequestId: 'move-1', targetRecordPid: 'line-1', expectedVersion: 0,
      operationType: 'update', payload: { quantity: 2 },
    };
    const rows = [
      { quantity: 2 },
      { $pda: { ...body, expectedVersion: undefined } },
      { $pda: { ...body, payload: {} } },
      { $pda: { ...body, targetRecordPid: 'line-2' } },
      { $pda: body },
    ].map((payload, index) => ({
      entry_pid: 'queue-' + index, queued_at: new Date().toISOString(), row_version: 1,
      kind: 'replenishment', command_code: 'inv:record_replenishment_progress',
      target_pid: 'line-1', payload, create_key: 'key-' + index,
    }));
    fetchResult.mockResolvedValueOnce({ code: '0', data: { records: rows } });
    const replay = await import('../offlineReplay');
    replay.startPdaOfflineShell(operator);
    await replay.replayNow('reconnected');
    expect(fetchResult).toHaveBeenCalledTimes(3);
    expect(fetchResult).toHaveBeenNthCalledWith(2, '/api/meta/commands/execute/inv:record_replenishment_progress', {
      method: 'post', headers, body,
    });
    expect(fetchResult.mock.calls[2][1].body.targetRecordPid).toBe('queue-4');
  });

  it.each([
    {
      name: 'success',
      result: { code: '0' },
      marker: 'inv:pda_mark_replayed',
      payload: { inv_pq_replayed_at: expect.any(String) },
    },
    {
      name: 'task reassigned',
      result: {
        code: '35000', message: 'Bad parameter', httpStatus: 400,
        context: {
          exception: 'BusinessException', detail: '任务已转派，请刷新后查看。',
          messageKey: '$i18n:inventory.error.putaway_claim_conflict',
        },
      },
      marker: 'inv:pda_mark_rejected',
      payload: { inv_pq_reject_reason: '任务已转派，请刷新后查看。' },
    },
    {
      name: 'stale task version',
      result: {
        code: 41001, message: 'Command target version conflict (expected 2, current 3)',
        httpStatus: 409, context: { errorCode: 'CAS_VERSION_CONFLICT', expectedVersion: 2, currentVersion: 3 },
      },
      marker: 'inv:pda_mark_rejected',
      payload: { inv_pq_reject_reason: '任务版本冲突，请刷新任务并核对剩余数量。' },
    },
    {
      name: 'confirmed serialization rollback',
      result: { code: 40900, httpStatus: 409, context: { errorCode: 'SERIALIZATION_ROLLBACK' } },
      marker: null, payload: null,
    },
    {
      name: 'ordinary stale version with the same wire code',
      result: { code: 40900, httpStatus: 409, message: 'Changed version' },
      marker: 'inv:pda_mark_rejected', payload: { inv_pq_reject_reason: 'Changed version' },
    },
    {
      name: 'structured server diagnostics',
      result: {
        code: '40000', message: 'System error', httpStatus: 500,
        context: { detail: 'private database details', messageKey: 'private error key' },
      },
      marker: null, payload: null,
    },
    { name: 'system error envelope', result: { code: '1', message: 'Internal system error' }, marker: null, payload: null },
    { name: 'busy server', result: { code: '503', httpStatus: 503 }, marker: null, payload: null },
    { name: 'network failure', result: { code: 'network_error' }, marker: null, payload: null },
  ])('preserves command identity and handles $name on replay', async ({ result, marker, payload }) => {
    window.history.replaceState({}, '', '/inventory/pda-putaway');
    const previousLanguage = document.documentElement.lang;
    document.documentElement.lang = 'zh-CN';
    const body = {
      clientRequestId: 'capture-1',
      payload: { inv_pt_confirm_qty: 2, inv_pt_target_location_id: 'location-1' },
      targetRecordPid: 'task-1',
      operationType: 'update',
      expectedVersion: 2,
    };
    const row = {
      entry_pid: 'queue-1',
      queued_at: new Date().toISOString(),
      kind: 'putaway',
      command_code: 'inv:putaway_confirm',
      target_pid: 'task-1',
      create_key: 'capture-1',
      row_version: 1,
      payload: { $pda: body },
    };
    fetchResult.mockImplementation(async (url: string) =>
      url.endsWith('/list')
        ? { code: '0', data: { records: [row] } }
        : url.endsWith('/inv:putaway_confirm')
          ? { ...result, data: null }
          : { code: '0', data: null },
    );
    try {
      const changes = vi.fn();
      const { subscribeNamedQueryChanges } = await import('~/shared/services/namedQueryChanges');
      const unsubscribe = subscribeNamedQueryChanges(changes);
      const replay = await import('../offlineReplay');
      replay.startPdaOfflineShell(operator);
      await replay.replayNow('route-entry');
      unsubscribe();
      expect(changes).toHaveBeenCalledTimes(marker ? 1 : 0);
      if (marker) {
        const codes = ['inv_pda_queue_view', 'inv_pda_home_summary'];
        if (marker === 'inv:pda_mark_replayed') codes.push('inv_pda_task_home', 'inv_pda_putaway_view', 'inv_pda_location_lookup');
        expect(changes).toHaveBeenCalledWith(new Set(codes));
      }
    } finally {
      document.documentElement.lang = previousLanguage;
    }
    expect(fetchResult).toHaveBeenCalledWith('/api/meta/commands/execute/inv:putaway_confirm', {
      method: 'post', headers, body,
    });
    if (marker) {
      expect(fetchResult).toHaveBeenCalledWith(`/api/meta/commands/execute/${marker}`, {
        method: 'post',
        headers,
        body: { payload, targetRecordPid: 'queue-1', operationType: 'update', expectedVersion: 1 },
      });
    } else {
      expect(fetchResult).toHaveBeenCalledTimes(2);
    }
  });
});
