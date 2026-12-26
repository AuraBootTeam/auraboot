// Run from web-admin. Profiles describe prestarted, isolated local stacks.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { f08Inventory, liveInventory, verify } from './check-report-journeys.mjs';

const [mode, config, root] = process.argv.slice(2);
assert(
  ['cycle', 'live'].includes(mode) && root,
  'report-cycle.mjs cycle|live profiles.json evidence-directory',
);
process.umask(0o077);
const campaign = randomUUID();
const out = resolve(root, campaign);
mkdirSync(out, { recursive: true });
console.log(out);
const save = (id, data) => writeFileSync(out + '/' + id + '.json', JSON.stringify(data, null, 2));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const profiles = JSON.parse(readFileSync(config, 'utf8'));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const live = mode === 'live';
const editions = ['oss', 'enterprise'];
const endpoints = new Set(),
  builds = new Set(),
  dbs = new Set();
for (const edition of editions) {
  const p = profiles[edition];
  assert(
    p.REPORT_QUALITY_EDITION === edition &&
      /^(localhost|127\.0\.0\.1)$/.test(p.PG_HOST) &&
      /^rpt_[a-z0-9_]+$/.test(p.PG_DB),
  );
  assert(!dbs.has(p.PG_DB));
  dbs.add(p.PG_DB);
  for (const key of ['PLAYWRIGHT_BASE_URL', 'BFF_URL', 'AURA_BE_BASE', 'REPORT_DELIVERY_URL']) {
    const u = new URL(p[key]);
    assert(
      ['localhost', '127.0.0.1'].includes(u.hostname) &&
        u.protocol === 'http:' &&
        u.port &&
        !endpoints.has(u.port),
    );
    endpoints.add(u.port);
    if (key === 'REPORT_DELIVERY_URL') assert.equal(u.port, p.REPORT_RECEIVER_PORT);
  }
  const build = sha(readFileSync(p.REPORT_JOURNEY_ARTIFACT));
  assert(!builds.has(build));
  builds.add(build);
  if (
    live &&
    (p.AGENT_LLM_STUB_MODE !== 'false' ||
      p.REPORT_AGENT_STUB !== '0' ||
      p.REPORT_MODEL_READY !== '1')
  ) {
    save('result', {
      campaign,
      commit,
      mode,
      status: 'BLOCKED',
      reason: 'No independent non-stub inference profile',
      edition,
    });
    process.exit(78);
  }
}
const environment = sha(
  JSON.stringify([
    hostname(),
    process.version,
    ...editions.map((e) => profiles[e].PG_DB),
    ...endpoints,
    ...builds,
  ]),
);
// Refresh browser state once per edition. Auth and failed campaigns never count as journeys.
function authenticate(edition) {
  const p = profiles[edition];
  const base = out + '/' + edition + '-auth';
  const auth = spawnSync(
    'pnpm',
    [
      'exec',
      'playwright',
      'test',
      'tests/auth.setup.ts',
      '--project=auth',
      '--no-deps',
      '--workers=1',
      '--retries=0',
      '--reporter=line,json',
      '--output=' + base,
      '-g',
      'authenticate as admin',
    ],
    {
      env: {
        ...process.env,
        ...p,
        PW_SKIP_WEBSERVER: '1',
        PW_ARTIFACT_DIR: base,
        AURA_EVIDENCE_DIR: base,
        PLAYWRIGHT_JSON_OUTPUT_FILE: base + '.json',
      },
      stdio: 'inherit',
    },
  );
  assert.equal(auth.status, 0, 'Authentication failed');
  assert.equal(JSON.parse(readFileSync(base + '.json', 'utf8')).stats.expected, 1);
}
const results = [];
function play(edition, run, part, titles) {
  const id = edition + '-' + run + '-' + part,
    base = out + '/' + id;
  const spec = part === 'grid' ? 'grid' : 'dataset';
  const pattern =
    '(?:' + titles.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$';
  const env = {
    ...process.env,
    ...profiles[edition],
    PW_SKIP_WEBSERVER: '1',
    PW_ARTIFACT_DIR: base,
    AURA_EVIDENCE_DIR: base,
    REPORT_F08: '1',
    REPORT_JOURNEY_RUN: run,
    REPORT_SHARED_LIVE: live ? '1' : '0',
    REPORT_E08: part === 'load' ? '1' : '0',
    REPORT_F123: '0',
    REPORT_COST_GATE: part === 'load' ? '1' : '0',
    PLAYWRIGHT_JSON_OUTPUT_FILE: base + '.json',
  };
  console.log(new Date().toISOString(), edition, run, part);
  const child = spawnSync(
    'pnpm',
    [
      'exec',
      'playwright',
      'test',
      'tests/e2e/designer/report-' + spec + '.spec.ts',
      '--project=chromium',
      '--no-deps',
      '--workers=1',
      '--retries=0',
      '--reporter=line,json',
      '--output=' + base,
      '-g',
      pattern,
    ],
    { env, stdio: 'inherit' },
  );
  const raw = readFileSync(base + '.json');
  const report = JSON.parse(raw);
  const observations = [];
  function collect(suite) {
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests)
        for (const a of t.annotations)
          if (a.type === 'report-http')
            observations.push({ title: spec.title, ...JSON.parse(a.description) });
    for (const c of suite.suites ?? []) collect(c);
  }
  collect(report);
  save(id + '-http', { sha256: sha(raw), observations, exit: child.status });
  assert.equal(child.status, 0, id);
  return report;
}
try {
  for (let round = 1; round <= (live ? 1 : 3); round++)
    for (const edition of editions) {
      const p = profiles[edition],
        run = campaign + '-r' + round;
      if (round === 1) authenticate(edition);
      const expected = {
        edition,
        run,
        commit,
        build: sha(readFileSync(p.REPORT_JOURNEY_ARTIFACT)),
      };
      assert.equal(expected.build, [...builds][editions.indexOf(edition)]);
      const profile = live ? 'live' : round === 1 ? 'f08' : 'f08-cost';
      const reports = live
        ? [play(edition, run, 'live', liveInventory[0])]
        : [
            ...(round === 1
              ? [
                  play(edition, run, 'business', f08Inventory[0]),
                  play(edition, run, 'grid', f08Inventory[1]),
                ]
              : []),
            play(edition, run, 'load', f08Inventory[2]),
          ];
      results.push(verify(reports, expected, profile));
      save('result', { campaign, environment, mode, status: 'RUNNING', results });
    }
  save('result', { campaign, environment, mode, status: 'PASSED', results });
} catch (error) {
  save('result', { campaign, environment, mode, status: 'FAILED', results });
  throw error;
}
