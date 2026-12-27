import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';

function requireBudget(ok, message) {
  if (!ok) throw new Error(message);
}

// React Router emits the transitive static imports for each route. Sum each
// asset once, including the manifest, with deterministic compression settings.
export function bundleBudget(root, limit = 500000) {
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
      requireBudget(!/\/(ajv|schema-compiler|FormDialog)-/i.test(name), 'Eager dependency ' + name);
      assets.add(name);
    }
  }
  add(entry);
  let home = Object.values(routes).find(r => r.path === '/home' || r.path === 'home');
  const seen = new Set();
  while (home) {
    requireBudget(!seen.has(home.id), 'Route cycle');
    seen.add(home.id);
    add(home);
    home = routes[home.parentId];
  }
  requireBudget(seen.has('root'), 'Missing home route or root');
  let bytes = 0;
  for (const name of assets) {
    bytes += brotliCompressSync(readFileSync(join(root, name)), {
      params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
    }).length;
  }
  requireBudget(bytes <= limit, 'Home JS bytes ' + bytes + ' exceed ' + limit);
  return { files: assets.size, bytes, limit };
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
  console.log(bundleBudget(process.argv[2] || 'web-admin/build/client'));
  if (process.argv[3]) console.log(runtimeBudget(JSON.parse(readFileSync(process.argv[3], 'utf8'))));
}
