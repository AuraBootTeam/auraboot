// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { PDA_SHELL_ROUTES } from '../offlineReplay';

function worker() {
  const listeners = new Map<string, (event: any) => void>();
  const cache = {
    addAll: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    match: vi.fn().mockResolvedValue(new Response('PDA recovery screen')),
    keys: vi.fn().mockResolvedValue([]),
  };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    match: vi.fn().mockResolvedValue(new Response('stale anonymous shell')),
  };
  const fetch = vi.fn().mockResolvedValue(new Response('fresh document'));
  runInNewContext(readFileSync(new URL('../../../../public/sw.js', import.meta.url), 'utf8'), {
    self: {
      location: { origin: 'https://example.test' },
      addEventListener: (name: string, listener: (event: any) => void) =>
        listeners.set(name, listener),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn().mockResolvedValue([]) },
    },
    caches,
    fetch,
    URL,
    Response,
    Request,
    console,
  });
  return { listeners, cache, caches, fetch };
}

describe('service worker document navigation boundary', () => {
  it.each([
    ['/api/auth/me', 'GET'],
    ['/p/orders/new.data?_routes=routes%2Fnew', 'GET'],
    ['/home.data', 'GET'],
    ['/p/orders.data', 'POST'],
    ['/api/commerce/merchant/stores/store/product-types', 'GET'],
    ['/api/meta/commands/execute/cmc:create_product', 'POST'],
    ['/api/meta/commands/execute/inv:pda_queue_offline', 'POST'],
  ])('leaves session-bound %s %s requests to the browser with a warm cache', (path, method) => {
    const { listeners, caches, fetch } = worker();
    const respondWith = vi.fn();
    listeners.get('fetch')!({
      request: { url: `https://example.test${path}`, mode: 'cors', method },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
    expect(caches.match).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves network delivery of inventory offline commands', async () => {
    const { listeners, fetch } = worker();
    const request = new Request(
      'https://example.test/api/meta/commands/execute/inv:pda_queue_offline',
      { method: 'POST', body: '{}', headers: { 'X-Aura-PDA-Actor': '12:operator-one' } },
    );
    let response: Promise<Response> | undefined;
    listeners.get('fetch')!({
      request,
      respondWith: (promise: Promise<Response>) => {
        response = promise;
      },
    });
    expect(await (await response)!.text()).toBe('fresh document');
    expect(fetch).toHaveBeenCalledWith(request);
  });
  it.each(['inv:record_blind_stock_count', 'inv:record_replenishment_progress'])('preserves %s and its owner on network failure', async (commandCode) => {
    const { listeners, cache, fetch } = worker();
    fetch.mockRejectedValueOnce(new TypeError('offline'));
    const body = JSON.stringify({ clientRequestId: 'original', expectedVersion: 3, payload: { countedQty: 2 } });
    const request = new Request(
      'https://example.test/api/meta/commands/execute/' + commandCode,
      { method: 'POST', body, headers: { 'X-Aura-PDA-Actor': '12:operator-one', Authorization: 'Bearer sample' } },
    );
    let response: Promise<Response> | undefined;
    listeners.get('fetch')!({ request, respondWith: (promise: Promise<Response>) => { response = promise; } });
    expect(await (await response)!.json()).toMatchObject({ code: 'OFFLINE_QUEUED' });
    expect(cache.put).toHaveBeenCalledOnce();
    const stored = await (cache.put.mock.calls[0][1] as Response).json();
    expect(stored).toMatchObject({
      actor: '12:operator-one', commandCode, body,
    });
    expect(JSON.stringify(stored)).not.toContain('Bearer sample');
    expect(await request.clone().text()).toBe(body);
  });

  it('does not pre-cache the authenticated root redirect', async () => {
    const { listeners, cache } = worker();
    let installed: Promise<unknown> | undefined;
    listeners.get('install')!({
      waitUntil: (promise: Promise<unknown>) => {
        installed = promise;
      },
    });
    await installed;
    expect(cache.addAll).toHaveBeenCalledOnce();
    expect(cache.addAll.mock.calls[0][0]).not.toContain('/');
    expect(cache.addAll.mock.calls[0][0]).toContain('/manifest.json');
  });

  it.each(['/', '/login', '/home', '/merchant/catalog'])(
    'leaves %s navigation to the browser even with a stale cache',
    (path) => {
      const { listeners, caches, fetch } = worker();
      const respondWith = vi.fn();
      listeners.get('fetch')!({
        request: { url: `https://example.test${path}`, mode: 'navigate', method: 'GET' },
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
      expect(caches.match).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(PDA_SHELL_ROUTES)(
    'preserves the %s network-first shell and offline fallback',
    async (path) => {
      const { listeners, cache, fetch } = worker();
      fetch.mockRejectedValueOnce(new TypeError('offline'));
      let response: Promise<Response> | undefined;
      listeners.get('fetch')!({
        request: { url: `https://example.test${path}`, mode: 'navigate', method: 'GET' },
        respondWith: (promise: Promise<Response>) => {
          response = promise;
        },
      });
      expect(await (await response)!.text()).toBe('PDA recovery screen');
      expect(fetch).toHaveBeenCalledOnce();
      expect(cache.match).toHaveBeenCalledOnce();
    },
  );
});

describe('PDA acknowledgements lost after submission', () => {
  const body = JSON.stringify({
    clientRequestId: 'unchanged', targetRecordPid: 'line-one', expectedVersion: 0,
    operationType: 'update', payload: { quantity: 2 },
  });

  function dispatch(response: Response, content = body, replay = false) {
    const { listeners, fetch, cache } = worker();
    fetch.mockResolvedValueOnce(response);
    const request = new Request('https://example.test/api/meta/commands/execute/inv%3Arecord_replenishment_progress', {
      method: 'POST', body: content, headers: {
        'X-Aura-PDA-Actor': '12:worker', Authorization: 'Bearer private',
        ...(replay ? { 'X-Aura-PDA-Replay': '1' } : {}),
      },
    });
    const respondWith = vi.fn();
    listeners.get('fetch')!({ request, respondWith });
    return { result: respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined, cache, fetch };
  }

  it.each([502, 504, 200])('saves the original command once on a missing receipt (%s)', async status => {
    const { result, cache, fetch } = dispatch(new Response('{"code":', {
      status, headers: { 'Content-Type': 'application/json' },
    }));
    expect(await (await result)!.json()).toMatchObject({ code: 'OFFLINE_QUEUED' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(cache.put).toHaveBeenCalledOnce();
    const stored = await (cache.put.mock.calls[0][1] as Response).json();
    expect(stored).toEqual({
      actor: '12:worker', commandCode: 'inv:record_replenishment_progress', body, capturedAt: expect.any(String),
    });
  });

  it.each([200, 401, 403, 409, 429, 500, 503])('preserves a definite response (%s)', async status => {
    const response = Response.json({ code: status === 200 ? '0' : '41001' }, { status });
    const { result, cache } = dispatch(response);
    expect(await result).toBe(response);
    expect(response.bodyUsed).toBe(false);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('cannot capture a replay, an unkeyed command, or claim success if storage fails', async () => {
    const response = new Response('gateway', { status: 502 });
    const replay = dispatch(response, body, true);
    expect(replay.result).toBeUndefined();
    expect(replay.fetch).not.toHaveBeenCalled();
    const unkeyed = dispatch(response, '{}');
    expect(await unkeyed.result).toBe(response);
    expect(unkeyed.cache.put).not.toHaveBeenCalled();
    const full = dispatch(response);
    full.cache.put.mockRejectedValueOnce(new Error('full'));
    expect(await full.result).toBe(response);
  });
});

it('preloads the small branded PNG without fetching the fallback ICO', async () => {
  const { listeners, cache } = worker();
  const tasks: Promise<unknown>[] = [];
  listeners.get('install')!({ waitUntil: (task: Promise<unknown>) => tasks.push(task) });
  await Promise.all(tasks);
  const assets = cache.addAll.mock.calls[0][0] as string[];
  expect(assets).toContain('/favicon-32x32.png');
  expect(assets).not.toContain('/favicon.ico');
  const manifest = JSON.parse(readFileSync(new URL('../../../../public/manifest.json', import.meta.url), 'utf8'));
  expect(manifest.icons).toContainEqual({ src: 'favicon-32x32.png', sizes: '32x32', type: 'image/png' });
});
