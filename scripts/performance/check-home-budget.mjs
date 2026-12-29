import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, brotliDecompressSync, gunzipSync } from 'node:zlib';

function requireBudget(ok, message) {
  if (!ok) throw new Error(message);
}

// React Router emits the transitive static imports for each route. Sum each
// asset once, including the manifest, with deterministic compression settings.
export function bundleBudget(root, limit = 500000, page = 'home') {
  const files = readdirSync(join(root, 'assets')).filter(n => /^manifest-[\w-]+\.js$/.test(n));
  requireBudget(files.length === 1, 'Expected one production route manifest');
  const path = '/assets/' + files[0];
  const raw = readFileSync(join(root, path), 'utf8');
  const { entry, routes } = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  const assets = new Set([path]);
  function add(record) {
    requireBudget(record?.module && Array.isArray(record.imports), 'Missing route module or imports');
    for (const name of [record.module, ...record.imports]) {
      requireBudget(/^\/assets\/[\w.-]+\.js$/.test(name), 'Unexpected module ' + name);
      if (page !== 'form') {
        requireBudget(!/\/(runtime-component-loaders|ComponentRuntimeManifest|form-manifest)-/i.test(name),
          'Eager form manifest ' + name);
      }
      if (page === 'form' || page === 'home') {
        requireBudget(!/\/(FilePreviewModal|ReferenceCreateDialog|MemberPicker|FileAttachmentField)-/i.test(name),
          'Eager dependency ' + name);
      }
      const forbidden = page === 'home' ? /\/(ajv|schema-compiler|FormDialog)-/i
        : /\/(ajv|schema-compiler|FormDialog|echarts|EChartsHost|ImportModal|ViewAnalysisDrawer|ColumnSettingsPanel|downloadListExport)-/i;
      requireBudget(!forbidden.test(name), 'Eager dependency ' + name);
      assets.add(name);
    }
  }
  add(entry);
  const routePath = { home: 'home', list: 'p/:pageKey', form: 'p/:pageKey/new' }[page];
  let route = Object.values(routes).find(r => r.path === '/' + routePath || r.path === routePath);
  const seen = new Set();
  while (route) {
    requireBudget(!seen.has(route.id), 'Route cycle');
    seen.add(route.id);
    add(route);
    route = routes[route.parentId];
  }
  requireBudget(seen.has('root'), 'Missing ' + page + ' route or root');
  if (page === 'form') {
    requireBudget([...assets].some(name => /\/runtime-component-loaders-/.test(name)),
      'Missing form control manifest in the create route');
  }
  let bytes = 0;
  for (const name of assets) {
    bytes += brotliCompressSync(readFileSync(join(root, name)), {
      params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
    }).length;
  }
  requireBudget(bytes <= limit, page + ' JS bytes ' + bytes + ' exceed ' + limit);
  return { files: assets.size, bytes, limit };
}

// Validate the emitted variants, including lazy chunks outside the route graph.
export function productionBudget(root) {
  const home = bundleBudget(root);
  const list = bundleBudget(root, 720000, 'list');
  // The manifest covers hydration, not schema-selected controls loaded afterwards.
  const form = bundleBudget(root, 450000, 'form');
  requireBudget(home.files <= 80 && list.files <= 145 && form.files <= 85, 'Static route file budget exceeded');
  const dir = join(root, 'assets');
  let variants = 0;
  for (const name of readdirSync(dir)) {
    if (!/^[\w.$-]+\.(js|css)$/.test(name) || name.startsWith('manifest-')) continue;
    const file = join(dir, name);
    const source = readFileSync(file);
    if (source.length < 1024) continue;
    for (const [suffix, decode] of [['.br', brotliDecompressSync], ['.gz', gunzipSync]]) {
      requireBudget(decode(readFileSync(file + suffix)).equals(source), 'Stale variant ' + name + suffix);
    }
    variants++;
  }
  requireBudget(variants > 0, 'No compressed assets');
  return { home, list, form, variants };
}

// Optional authenticated warm run from measure-home.mjs on a dedicated runner.
export function runtimeBudget(report) {
  requireBudget(report.conditions?.browserCache === 'warm' && report.conditions?.delivery === 'unified',
    'Expected unified warm home samples');
  const samples = report.runs.filter(r => !r.warmup);
  requireBudget(report.status === 'measured' && samples.length >= 20, 'Incomplete home samples');
  requireBudget(samples.every(r => r.requests?.length === 1 && r.requests[0] === '/api/notifications/stream'),
    'Expected a single notification stream and no duplicate API reads');
  const sql = sqlBudget(samples, 30);
  requireBudget(samples.filter(r => r.dictionaryHit === true).length >= samples.length * .95, 'Dictionary misses');
  for (const [key, limit] of Object.entries({ htmlBytes: 30000, readyMs: 250, ttfbMs: 120 })) {
    const values = samples.map(r => r[key]).sort((a,b) => a-b);
    requireBudget(values.every(v => Number.isFinite(v) && v > 0) &&
      values[Math.ceil(values.length * .95)-1] <= limit, key + ' missing or above budget');
  }
  return { samples: samples.length, sql };
}

// The foreground estimate excludes known scheduler probes only. Bound the
// raw reads too, so changes to classification cannot hide growing DB load.
function sqlBudget(samples, rawLimit) {
  const values = samples.map(r => r.sql);
  requireBudget(values.every(v => v && Number.isSafeInteger(v.reads) && v.reads > 0 &&
    Number.isSafeInteger(v.background) && v.background >= 0 &&
    v.foreground === v.reads - v.background && v.foreground > 0), 'Incomplete isolated SQL samples');
  const percentile = (key, fraction) => values.map(v => v[key]).sort((a,b) => a-b)[Math.ceil(values.length*fraction)-1];
  const p50 = percentile('foreground', .5);
  const p95 = percentile('foreground', .95);
  const raw95 = percentile('reads', .95);
  requireBudget(p50 <= 6 && p95 <= 10 && raw95 <= rawLimit,
    `SQL budget exceeded: foreground P50=${p50} P95=${p95}, raw P95=${raw95}`);
  return { p50, p95, raw95 };
}

export function listBudget(rows) {
  requireBudget(rows.length >= 20 && rows.every(r => r.sql?.model === 1 && r.sql.counts === 0 &&
    r.total === null && r.records === 20 && Number.isFinite(r.ms) && r.ms > 0), 'Invalid list probe or duplicate SQL');
  const p95 = rows.map(r => r.ms).sort((a,b) => a-b)[Math.ceil(rows.length*.95)-1];
  requireBudget(p95 <= 100, 'List API P95 exceeds 100 ms');
  return sqlBudget(rows, 15);
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] || 'web-admin/build/client';
  console.log(productionBudget(root));
  if (process.argv[3]) console.log(runtimeBudget(JSON.parse(readFileSync(process.argv[3], 'utf8'))));
}

// Chromium can emit ERR_ABORTED after the router consumed its final chunk.
// Keep the raw event. Require matching evidence from the reader and the BFF.
function completedCreateRoute(row) {
  const route = row.route;
  const responses = row.wire?.filter(r => r.client && r.kind === 'router');
  return row.canceled === 1 && row.canceledTypes?.length === 1 &&
    row.canceledTypes[0] === 'fetch-create-route' && route?.requests === 1 &&
    route.status === 200 && route.chunks > 0 && route.eof === true && row.editable === true &&
    responses?.length === 1 && responses[0].status === 200 && responses[0].bytes > 0;
}

// Dedicated Chromium + PostgreSQL runner only. Never infer a pass from missing measurements.
export function interactionBudget(samples) {
  requireBudget(samples.length >= 20, 'Expected at least 20 complete samples');
  const result = {};
  for (const [op, ms, requests, reads, commits, bytes] of [
    ['home', 250, 135, 8, null, 760000], ['list', 300, 190, 15, null, 1050000],
    ['search', 100, 1, 4, 5], ['next', 100, 1, 4, 5], ['previous', 100, 1, 4, 5], ['large', 100, 1, 4, 4],
    ['form', 150, 20, 5, null, 60000],
  ]) {
    const rows = samples.map(sample => sample[op]);
    for (const row of rows) {
      requireBudget(Number.isFinite(row?.ms) && row.ms > 0 && Number.isSafeInteger(row.requests) &&
        row.requests > 0 && row.requests <= requests && row.errors === 0, op + ' invalid navigation or request budget');
      requireBudget(Number.isSafeInteger(row.bytes) && row.bytes > 0 && (!bytes || row.bytes <= bytes) &&
        Number.isSafeInteger(row.responses) && row.responses > 0 &&
        (row.canceled === 0 || (op === 'form' && completedCreateRoute(row))), op + ' wire regression');
      if (op === 'home' || op === 'list') requireBudget(Number.isFinite(row.ttfb) && row.ttfb > 0, 'Missing TTFB');
      if (op === 'form') requireBudget(row.api === 1 && row.sql?.foregroundWrites === 0, 'Unexpected form API or write');
      requireBudget(row.sql?.model === (op === 'home' || op === 'form' ? 0 : 1) && row.sql.counts === 0 &&
        Number.isSafeInteger(row.sql.foreground) && row.sql.foreground > 0, op + ' invalid query count');
      if (commits) requireBudget(Number.isSafeInteger(row.commits) && row.commits > 0 &&
        row.commits <= commits && row.listRequests === 1, op + ' React or API regression');
    }
    const p95 = values => values.sort((a,b) => a-b)[Math.ceil(values.length * .95)-1];
    const ready = p95(rows.map(r => r.ms));
    const sql = p95(rows.map(r => r.sql.foreground));
    requireBudget(ready <= ms && sql <= reads, op + ' P95 exceeded ' + JSON.stringify({ ready, sql }));
    result[op] = { ready, sql, canceled: rows.reduce((n, r) => n + r.canceled, 0), requests: p95(rows.map(r => r.requests)), bytes: p95(rows.map(r => r.bytes)) };
  }
  return result;
}
