import { registerFixtureWorkspace } from './fixtures/workspace-control.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, chmodSync, realpathSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprintDirectory, verifyResumeState, loadResumeState } from '../lib/golden-resume-state.mjs';

// Pure identity controls and test-owned dependency fixtures; no product runtime is started.
function fixture() {
  const backend = { path: '/state/artifacts/backend.jar', hash: 'artifact-hash' };
  const dependencies = { root: '/dependencies', hash: 'dependency-hash' };
  const plugins = { root: '/plugins', hash: 'plugin-hash' };
  const plan = { schemaVersion: 1, runtime: 'owned', repo: '/oss', sourceCommit: 'commit', backend,
    ports: { backend: 6600, web: 5300, bff: 6300 }, llmStubMode: 'true',
    database: 'auraboot_200', redisDatabase: '5', dependencies, plugins };
  return { repo: '/oss', plan, planHash: 'plan-hash', dependencies: { ...dependencies }, plugins: { ...plugins },
    manifest: { runtime: 'owned', sourceCommit: 'commit', backendArtifact: { ...backend }, resumePlan: { hash: 'plan-hash' } },
    report: { verdict: 'ok', runtime: 'owned',
      sources: [{ key: 'auraboot', status: 'ok', expected: { root: '/oss', commit: 'commit' } }],
      artifacts: [{ key: 'backend', status: 'ok', path: backend.path, expected: { hash: backend.hash, sourceCommit: 'commit' } }],
      ports: Object.fromEntries(Object.entries(plan.ports).map(([key, port]) => [key, { port }])),
      environment: { POSTGRES_DB: plan.database, REDIS_DATABASE: plan.redisDatabase } } };
}
test('returns only the bound backend and retained LLM mode for unchanged launch inputs', () => {
  assert.deepEqual(verifyResumeState(fixture()), { backend: '/state/artifacts/backend.jar', llmStubMode: 'true', redisHost: '127.0.0.1', redisPort: '6379', telemetryEnvironment: {} });
});
const mutations = {
  'Workspace drift': f => { f.report.verdict = 'invalid'; },
  'foreign runtime': f => { f.plan.runtime = 'foreign'; },
  'foreign root': f => { f.plan.repo = '/foreign'; },
  'unbound plan': f => { f.planHash = 'changed'; },
  'foreign manifest': f => { f.manifest.runtime = 'foreign'; },
  'manifest source drift': f => { f.manifest.sourceCommit = 'changed'; },
  'manifest backend drift': f => { f.manifest.backendArtifact.hash = 'changed'; },
  'source commit drift': f => { f.report.sources[0].expected.commit = 'changed'; },
  'source root drift': f => { f.report.sources[0].expected.root = '/foreign'; },
  'source missing': f => { f.report.sources = []; },
  'artifact bytes changed': f => { f.report.artifacts[0].expected.hash = 'changed'; },
  'artifact path changed': f => { f.report.artifacts[0].path = '/foreign.jar'; },
  'artifact source changed': f => { f.report.artifacts[0].expected.sourceCommit = 'changed'; },
  'artifact missing': f => { f.report.artifacts = []; },
  'LLM mode changed': f => { f.plan.llmStubMode = 'invalid'; },
  'port changed': f => { f.report.ports.web.port++; },
  'port absent on both sides': f => { delete f.report.ports.web; delete f.plan.ports.web; },
  'database changed': f => { f.report.environment.POSTGRES_DB = 'foreign'; },
  'database absent on both sides': f => { delete f.report.environment.POSTGRES_DB; delete f.plan.database; },
  'Redis namespace changed': f => { f.report.environment.REDIS_DATABASE = 'foreign'; },
  'dependency bytes changed': f => { f.dependencies.hash = 'changed'; },
  'dependency root changed': f => { f.dependencies.root = '/foreign'; },
  'plugin bytes changed': f => { f.plugins.hash = 'changed'; },
  'plugin root changed': f => { f.plugins.root = '/foreign'; },
};
for (const [label, mutate] of Object.entries(mutations)) test(`refuses ${label} before constructing launch arguments`, () => {
  const f = fixture(); mutate(f); assert.throws(() => verifyResumeState(f));
});
test('dependency fingerprints detect byte, mode and linked target changes with deterministic traversal', t => {
  const root = mkdtempSync(join(tmpdir(), 'golden-resume-dependencies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deps = join(root, 'deps'), target = join(root, 'target'); mkdirSync(deps); mkdirSync(target);
  writeFileSync(join(target, 'entry.js'), 'original'); symlinkSync(target, join(deps, 'package'));
  symlinkSync(deps, join(target, 'cycle'));
  const first = fingerprintDirectory(deps);
  assert.deepEqual(fingerprintDirectory(deps), first);
  writeFileSync(join(target, 'entry.js'), 'changed');
  assert.notEqual(fingerprintDirectory(deps).hash, first.hash);
  writeFileSync(join(target, 'entry.js'), 'original');
  assert.deepEqual(fingerprintDirectory(deps), first);
  chmodSync(join(target, 'entry.js'), 0o700);
  assert.notEqual(fingerprintDirectory(deps).hash, first.hash);
  chmodSync(join(target, 'entry.js'), 0o644);
  const other = join(root, 'other'); mkdirSync(other); writeFileSync(join(other, 'entry.js'), 'original');
  rmSync(join(deps, 'package')); symlinkSync(other, join(deps, 'package'));
  assert.notEqual(fingerprintDirectory(deps).hash, first.hash);
});

function privateFixture(t, lifecycle = 'resuming') {
  const temporary = mkdtempSync(join(tmpdir(), 'golden-resume-private-')), root = realpathSync(temporary);
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const f = fixture(); f.repo = join(root, 'oss'); f.plan.repo = f.repo;
  f.report.sources[0].expected.root = f.repo; f.report.metadata = { lifecycle };
  f.report.stateDir = join(root, 'state');
  const deps = join(f.repo, 'web-admin/node_modules'), plugins = join(f.report.stateDir, 'golden/owned/pf4j-plugins');
  mkdirSync(deps, { recursive: true }); mkdirSync(plugins, { recursive: true });
  writeFileSync(join(deps, 'entry.js'), 'dependency'); writeFileSync(join(plugins, 'plugin.jar'), 'plugin');
  f.plan.dependencies = fingerprintDirectory(deps); f.plan.plugins = fingerprintDirectory(plugins);
  const bytes = JSON.stringify(f.plan, null, 2) + '\n';
  f.manifest.resumePlan.hash = createHash('sha256').update(bytes).digest('hex');
  const privateRoot = join(f.report.stateDir, 'runtimes/owned/oss-golden-stack');
  mkdirSync(privateRoot, { recursive: true });
  writeFileSync(join(privateRoot, 'resume.json'), bytes);
  writeFileSync(join(privateRoot, 'manifest.json'), JSON.stringify(f.manifest));
  const cli = join(root, 'aura');
  writeFileSync(cli, '#!/usr/bin/env node\n' + `console.log(${JSON.stringify(JSON.stringify(f.report))});\n`, { mode: 0o755 });
  return { f, cli, deps, plugins, privateRoot };
}
test('public loader accepts unchanged private fixtures only inside the lifecycle transaction', t => {
  const { f, cli } = privateFixture(t);
  assert.deepEqual(loadResumeState('owned', f.repo, cli), { backend: f.plan.backend.path, llmStubMode: 'true', redisHost: '127.0.0.1', redisPort: '6379', telemetryEnvironment: {} });
});
test('public loader refuses an open runtime before any launch can begin', t => {
  const { f, cli } = privateFixture(t, 'open');
  assert.throws(() => loadResumeState('owned', f.repo, cli), /lifecycle transaction/);
});
for (const key of ['deps', 'plugins']) test(`public loader refuses modified retained ${key} bytes`, t => {
  const fixture = privateFixture(t);
  writeFileSync(join(fixture[key], key === 'deps' ? 'entry.js' : 'plugin.jar'), 'changed');
  assert.throws(() => loadResumeState('owned', fixture.f.repo, fixture.cli), /Retained launch input changed/);
});
test('public loader refuses an altered private launch recipe', t => {
  const { f, cli, privateRoot } = privateFixture(t);
  f.plan.llmStubMode = 'false'; writeFileSync(join(privateRoot, 'resume.json'), JSON.stringify(f.plan));
  assert.throws(() => loadResumeState('owned', f.repo, cli), /not bound/);
});

for (const action of ['suspend', 'resume']) test(`product ${action} entry delegates to Workspace and preserves its failure exit`, t => {
  const root = mkdtempSync(join(tmpdir(), 'golden-lifecycle-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = join(root, 'calls');
  writeFileSync(join(root, 'dev.sh'), '# fixture workspace marker\n');
  writeFileSync(join(root, 'aura'), '#!/usr/bin/env node\n' +
    `require('node:fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n');process.exit(7);\n`,
  { mode: 0o755 });
  registerFixtureWorkspace(root, root);
  const result = spawnSync('bash', [fileURLToPath(new URL('../oss-golden-stack.sh', import.meta.url)), action, 'owned'],
    { env: { ...process.env, AURA_WORKSPACE_ROOT: root, AURA_WORKSPACE_STATE_DIR: join(root, 'state') }, encoding: 'utf8' });
  assert.equal(result.status, 7, result.stderr);
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [['runtime', action, 'owned']]);
});

test('public loader binds bounded logging bytes and rejects later config drift', t => {
  const { f, cli, plugins, privateRoot } = privateFixture(t);
  const config = join(plugins, '..', 'backend-logback.xml');
  writeFileSync(config, '<configuration>bounded log fixture</configuration>');
  f.plan.logging = { path: realpathSync(config), hash: createHash('sha256').update(readFileSync(config)).digest('hex') };
  const bytes = JSON.stringify(f.plan, null, 2) + '\n';
  f.manifest.resumePlan.hash = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(privateRoot, 'resume.json'), bytes);
  writeFileSync(join(privateRoot, 'manifest.json'), JSON.stringify(f.manifest));
  assert.equal(loadResumeState('owned', f.repo, cli).loggingConfig, realpathSync(config));
  writeFileSync(config, '<configuration>unbounded changed fixture</configuration>');
  assert.throws(() => loadResumeState('owned', f.repo, cli), /Retained logging input changed/);
});
test('public loader refuses a logging config absent from the frozen legacy recipe', t => {
  const { f, cli, plugins } = privateFixture(t);
  writeFileSync(join(plugins, '..', 'backend-logback.xml'), '<configuration>unbound</configuration>');
  assert.throws(() => loadResumeState('owned', f.repo, cli), /Retained logging input changed/);
});


test('retains an explicitly disabled Redis host and the telemetry configuration', () => {
  const f = fixture();
  f.plan.redisHost = '';
  f.plan.telemetryEnvironment = { MANAGEMENT_TRACING_ENABLED: 'true', OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:14318/v1/traces' };
  const value = verifyResumeState(f);
  assert.equal(value.redisHost, '');
  assert.deepEqual(value.telemetryEnvironment, f.plan.telemetryEnvironment);
  for (const environment of [{ SESSION_SECRET: 'must-not-be-replayed' }, { MANAGEMENT_TRACING_ENABLED: 'true\nUNSAFE=value' }]) {
    f.plan.telemetryEnvironment = environment;
    assert.throws(() => verifyResumeState(f), /Invalid telemetry/);
  }
});


test('production resume requires the exact compiled frontend bytes and mode', () => {
  const f = fixture();
  f.plan.telemetryEnvironment = { AURA_WEB_MODE: 'production' };
  f.plan.frontendBuild = { root: '/oss/web-admin/build', hash: 'compiled-client-and-ssr' };
  f.frontendBuild = { ...f.plan.frontendBuild };
  f.plan.sessionSecretFile = { root: '/owned/session-secret', hash: 'private-input-hash' };
  f.sessionSecretFile = { ...f.plan.sessionSecretFile };
  assert.equal(verifyResumeState(f).telemetryEnvironment.AURA_WEB_MODE, 'production');
  f.plan.telemetryEnvironment.SESSION_SECRET_SECONDARY_FILE = '/owned/other';
  assert.throws(() => verifyResumeState(f), /secondary session configuration changed/);
  f.plan.secondarySessionFile = { root: '/owned/other', hash: 'other-hash' };
  f.secondarySessionFile = { ...f.plan.secondarySessionFile };
  assert.equal(verifyResumeState(f).telemetryEnvironment.SESSION_SECRET_SECONDARY_FILE, '/owned/other');
  f.secondarySessionFile.hash = 'changed';
  assert.throws(() => verifyResumeState(f), /secondary session configuration changed/);
  f.secondarySessionFile = { ...f.plan.secondarySessionFile };
  delete f.plan.telemetryEnvironment.SESSION_SECRET_SECONDARY_FILE;
  assert.throws(() => verifyResumeState(f), /secondary session configuration changed/);
  f.plan.telemetryEnvironment.SESSION_SECRET_SECONDARY_FILE = '/owned/other';
  f.frontendBuild.hash = 'changed';
  assert.throws(() => verifyResumeState(f), /production frontend changed/);
  f.frontendBuild = { ...f.plan.frontendBuild };
  f.plan.telemetryEnvironment.AURA_WEB_MODE = 'development';
  assert.throws(() => verifyResumeState(f), /production frontend changed/);
});

function privateRedisFixture() {
  const f = fixture();
  f.plan.redisHost = '127.0.0.1'; f.plan.redisPort = '16317';
  const config = { runtime: 'owned', repo: f.repo, host: '127.0.0.1', port: 16317, database: '5',
    dataDirectory: '/state/redis/owned' };
  f.plan.isolatedRedis = { path: '/state/isolated-redis.json', hash: 'redis-config-hash', config };
  f.isolatedRedis = structuredClone(f.plan.isolatedRedis);
  f.manifest.redisEndpoint = { isolated: true, host: '127.0.0.1', port: 16317, database: '5' };
  return f;
}

test('retains the private Redis port and descriptor for restart before the backend', () => {
  const value = verifyResumeState(privateRedisFixture());
  assert.equal(value.redisPort, '16317'); assert.equal(value.isolatedRedisPort, '16317');
});

for (const [label, mutate] of Object.entries({
  'private Redis port': f => { f.plan.redisPort = '16311'; },
  'private Redis descriptor bytes': f => { f.isolatedRedis.hash = 'changed'; },
  'missing private Redis descriptor': f => { f.isolatedRedis = null; },
  'private Redis runtime': f => { f.isolatedRedis.config.runtime = 'foreign'; },
  'private Redis source': f => { f.isolatedRedis.config.repo = '/foreign'; },
  'private Redis database': f => { f.isolatedRedis.config.database = '0'; },
  'private Redis storage': f => { f.isolatedRedis.config.dataDirectory = '/foreign'; },
  'private Redis downgraded to shared': f => { f.manifest.redisEndpoint.isolated = false; },
})) test(`refuses changed ${label} before resume`, () => {
  const f = privateRedisFixture(); mutate(f); assert.throws(() => verifyResumeState(f));
});

test('private demo configuration is exclusive, stable and checked before reuse', async t => {
  const { demoKeyDigest } = await import('../lib/golden-resume-state.mjs');
  const root = mkdtempSync(join(tmpdir(), 'delivery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(demoKeyDigest(root), null);
  const fingerprint = demoKeyDigest(root, true);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(demoKeyDigest(root), fingerprint);
  assert.throws(() => demoKeyDigest(root, true), /EEXIST/);
  const file = join(root, 'demo-encryption.properties');
  chmodSync(file, 0o644);
  assert.throws(() => demoKeyDigest(root), /private demo/);
  chmodSync(file, 0o600);
  writeFileSync(file, 'invalid');
  assert.throws(() => demoKeyDigest(root), /encryption/);
});

test('private demo configuration rejects symbolic and hard links', async t => {
  const { demoKeyDigest } = await import('../lib/golden-resume-state.mjs');
  const { linkSync, symlinkSync, unlinkSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'delivery-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const other = mkdtempSync(join(root, 'other-'));
  const original = join(root, 'demo-encryption.properties');
  const alias = join(other, 'demo-encryption.properties');
  const digest = demoKeyDigest(root, true);
  symlinkSync(original, alias);
  assert.throws(() => demoKeyDigest(other), { code: 'ELOOP' });
  unlinkSync(alias);
  linkSync(original, alias);
  assert.throws(() => demoKeyDigest(root), /private demo/);
  unlinkSync(alias);
  assert.equal(demoKeyDigest(root), digest);
});
