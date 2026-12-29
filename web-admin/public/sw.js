/**
 * AuraBoot Service Worker — Offline Cache (GAP-026)
 *
 * Strategy: Browser-owned authenticated APIs, cache-first static assets.
 * Provides basic offline capability for previously visited pages.
 *
 * PDA offline shell (WMS D3, feat/pda-offline-shell):
 *  - PDA page shells (five routes) are network-first with cache fallback, so
 *    previously visited PDA pages stay reachable in weak-network zones.
 *  - PDA commands with missing acknowledgements, including an explicit
 *    offline enqueue (`inv:pda_queue_offline`) are stashed in the
 *    `pda-offline-outbox` cache; the page-side replay executor drains it on
 *    reconnect (create_key idempotency + version CAS per plugins#779).
 */

const CACHE_NAME = 'auraboot-v4';
const OUTBOX_CACHE = 'pda-offline-outbox';
const STATIC_ASSETS = ['/manifest.json', '/favicon-32x32.png'];

// PDA H5 shells (WMS D3): network-first navigation with cache fallback so a
// previously visited PDA page keeps rendering offline.
const PDA_SHELL_ROUTES = {
  '/inventory/pda-tasks': 'PDA 作业',
  '/inventory/pda-receive': 'PDA 收货',
  '/inventory/pda-putaway': 'PDA 上架',
  '/inventory/pda-replenishment': 'PDA 补货',
  '/inventory/pda-pick': 'PDA 拣选',
  '/inventory/pda-stockcheck': 'PDA 盲盘',
};

// Offline capture: PDA command POSTs (incl. the offline enqueue itself) that
// fail at the network level are stashed verbatim; the page executor turns each
// into an inv_pda_offline_queue row and replays it with the row's create_key
// (plugins#779 semantics).
const PDA_COMMAND_EXECUTE_PREFIX = '/api/meta/commands/execute/';
const PDA_COMMANDS = new Set([
  'inv:pda_queue_offline',
  'inv:confirm_warehouse_in',
  'inv:putaway_confirm',
  'inv:record_replenishment_progress',
  'inv:record_issue_pick',
  'inv:submit_blind_stock_count',
  'inv:record_blind_stock_count',
]);

// Install: pre-cache essential assets
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

// Activate: clean old caches (keep the offline outbox)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((n) => n !== CACHE_NAME && n !== OUTBOX_CACHE).map((n) => caches.delete(n)),
        ),
      ),
  );
  self.clients.claim();
});

// Fetch: network-first for API, cache-first for assets
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip WebSocket, SSE, and external URLs
  if (url.pathname.includes('/ws') || url.pathname.includes('/stream')) return;
  if (url.origin !== self.location.origin) return;

  const pdaRoute = Object.keys(PDA_SHELL_ROUTES).find(
    (route) => url.pathname === route || url.pathname.startsWith(route + '/'),
  );
  if (request.method === 'GET' && request.mode === 'navigate' && pdaRoute) {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok && !response.redirected) {
            try {
              const cache = await caches.open(CACHE_NAME);
              await cache.put(pdaRoute, pdaOfflineResponse(pdaRoute));
            } catch (error) {
              console.warn('[sw] could not persist the PDA recovery screen', error);
            }
          }
          return response;
        })
        .catch(async () => (await (await caches.open(CACHE_NAME)).match(pdaRoute)) || offlineResponse()),
    );
    return;
  }

  if (request.method === 'POST' && url.pathname.startsWith(PDA_COMMAND_EXECUTE_PREFIX)) {
    const commandCode = decodeURIComponent(url.pathname.slice(PDA_COMMAND_EXECUTE_PREFIX.length));
    const actor = request.headers?.get('X-Aura-PDA-Actor');
    const replay = request.headers?.has('X-Aura-PDA-Replay');
    if (PDA_COMMANDS.has(commandCode) && actor && /^\d+:[A-Za-z0-9_-]{1,64}$/.test(actor) && !replay) {
      const snapshot = request.clone();
      event.respondWith(deliverPdaCommand(request, snapshot, commandCode, actor));
    }
    return;
  }

  // Skip other non-GET requests
  if (request.method !== 'GET') return;

  // Authenticated documents and redirects must use the browser's navigation
  // pipeline. A cached redirected root response cannot satisfy a navigation
  // request with redirect=manual and can also retain an anonymous login shell.
  // Only the explicit PDA shells above opt in to offline document caching.
  if (request.mode === 'navigate') return;

  // API results depend on the current user and tenant. Never serve responses
  // cached by another session, or proxy unrelated products through PDA replay.
  // React Router streams carry the same session-bound data. Do not interpose
  // a worker-owned response stream between the network and the route decoder.
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('.data')) return;

  // Static assets: cache-first with network fallback
  event.respondWith(
    caches
      .match(request)
      .then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok && shouldCache(url.pathname)) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      })
      .catch(() => offlineResponse()),
  );
});

// A proxy can lose the acknowledgement after the transaction commits. Never
// mint a new request ID or report an unconfirmed physical movement as unposted.
async function deliverPdaCommand(request, snapshot, commandCode, actor) {
  let response;
  let failure;
  try {
    response = await fetch(request);
    if (response.status !== 502 && response.status !== 504) {
      // A body stream may break after HTTP 200 headers have already arrived.
      if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
        await response.clone().json();
      }
      return response;
    }
  } catch (error) {
    failure = error;
  }
  if (!await stashOfflineCommand(snapshot, commandCode, actor)) {
    if (response) return response;
    throw failure;
  }
  return new Response(
    JSON.stringify({
      code: 'OFFLINE_QUEUED',
      message: 'Saved on this device. Check the original receipt before submitting again.',
      data: { offlineQueued: true },
    }),
    { status: 503, headers: { 'Content-Type': 'application/json' } },
  );
}

async function stashOfflineCommand(requestSnapshot, commandCode, actor) {
  try {
    const body = await requestSnapshot.text();
    const original = JSON.parse(body);
    if (typeof original?.clientRequestId !== 'string' || !original.clientRequestId.trim()) return false;
    const entry = {
      capturedAt: new Date().toISOString(),
      commandCode,
      actor,
      body,
    };
    const cache = await caches.open(OUTBOX_CACHE);
    await cache.put(
      new Request(
        `${self.location.origin}/__pda-outbox/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ),
      new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json' } }),
    );
    const count = (await cache.keys()).length;
    self.clients.matchAll({ type: 'window' }).then((clients) => {
      clients.forEach((client) =>
        client.postMessage({ type: 'PDA_OUTBOX_STASHED', pending: count }),
      );
    });
    return true;
  } catch (err) {
    console.warn('[sw] pda offline stash failed', err);
    return false;
  }
}

function shouldCache(pathname) {
  return (
    pathname.endsWith('.js') ||
    pathname.endsWith('.css') ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.svg') ||
    pathname.endsWith('.woff2')
  );
}

function pdaOfflineResponse(route) {
  const title = PDA_SHELL_ROUTES[route];
  const document = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · 离线</title>
<style>
:root{color-scheme:light;--ink:#172334;--muted:#405269;--brand:#1456a1;--line:#ced9e6;--canvas:#f2f6fa}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.6 system-ui,sans-serif}
main{margin:clamp(1rem,6vw,3rem) auto;max-width:31rem;padding:1.5rem;background:#fff;border:1px solid var(--line);border-radius:.85rem;width:calc(100% - 2rem)}
h1{margin:0 0 .65rem;font-size:1.65rem;line-height:1.25}
p{color:var(--muted);margin:0 0 1.2rem}
[role=status]{color:var(--ink);font-weight:650}
a{display:block;text-align:center;padding:.7rem 1rem;background:var(--brand);color:#fff;border-radius:.45rem;text-decoration:none;font-weight:650}
a:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
</style>
</head>
<body>
<main data-testid="pda-offline-shell">
<h1>${title}</h1>
<p role="status">当前离线</p>
<p>联网后重新打开作业页。已入队的作业会在重连后继续提交。</p>
<a href="${route}">重新连接</a>
</main>
</body>
</html>`;
  return new Response(document, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function offlineResponse() {
  return new Response(
    '<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h1>Offline</h1><p>You are currently offline. Please check your connection.</p></body></html>',
    { headers: { 'Content-Type': 'text/html' }, status: 503 },
  );
}
