import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const helper = new URL('./lib/web-admin-node-modules.sh', import.meta.url).pathname;

function write(root, relative, content, mode = 0o644) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, { mode });
}

function fixture({ brokenRouter = false, brokenNative = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-node-modules-'));
  const modules = path.join(root, 'web-admin', 'node_modules');
  write(modules, 'react/index.js', 'module.exports = {};\n');
  write(modules, 'react-dom/client.js', 'module.exports = {};\n');
  write(modules, '@tailwindcss/vite/dist/index.mjs', 'export {};\n');
  write(modules, 'tailwindcss/index.css', '');
  write(modules, '.bin/react-router', '#!/bin/sh\nexit 0\n', 0o755);
  if (!brokenRouter) write(modules, '@react-router/dev/bin.js', '#!/usr/bin/env node\n');
  write(
    modules,
    '@tailwindcss/vite/node_modules/lightningcss/package.json',
    JSON.stringify({ name: 'lightningcss', main: 'index.js' }),
  );
  write(
    modules,
    '@tailwindcss/vite/node_modules/lightningcss/index.js',
    brokenNative
      ? "throw Object.assign(new Error('wrong ELF class'), { code: 'ERR_DLOPEN_FAILED' });\n"
      : "exports.transform = () => ({ code: Buffer.from('.a{color:red}') });\n",
  );
  return { root, modules };
}

function usable(modules) {
  return spawnSync('bash', ['-c', 'source "$1"; web_admin_node_modules_usable "$2"', 'bash', helper, modules]);
}

test('accepts a complete dependency view whose native probe executes', () => {
  const value = fixture();
  try {
    assert.equal(usable(value.modules).status, 0);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test('rejects a missing @react-router/dev executable target', () => {
  const value = fixture({ brokenRouter: true });
  try {
    assert.notEqual(usable(value.modules).status, 0);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test('rejects a dependency view whose lightningcss native load fails', () => {
  const value = fixture({ brokenNative: true });
  try {
    assert.notEqual(usable(value.modules).status, 0);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

function capsuleFixture() {
  const value = fixture();
  const capsule = path.join(fs.realpathSync(value.root), 'f'.repeat(64));
  const store = path.join(capsule, '.pnpm');
  const packages = path.join(store, 'packages', 'node_modules');
  fs.mkdirSync(path.dirname(packages), { recursive: true });
  fs.renameSync(value.modules, packages);
  const view = path.join(capsule, 'node_modules');
  fs.mkdirSync(view);
  for (const entry of fs.readdirSync(packages)) {
    fs.symlinkSync(path.join(packages, entry), path.join(view, entry));
  }
  fs.symlinkSync(view, value.modules);
  const receipt = {
    schemaVersion: 1, dependencyKey: `sha256:${path.basename(capsule)}`,
    dependenciesDir: view, virtualStoreDir: store,
    platform: process.platform, arch: process.arch, nodeAbi: process.versions.modules,
  };
  const marker = path.join(capsule, '.aura-dependency-capsule.json');
  fs.writeFileSync(marker, JSON.stringify(receipt));
  return { ...value, marker, receipt };
}

test('reuses a published capsule with owner-verified virtual-store links', () => {
  const value = capsuleFixture();
  try { assert.equal(usable(value.modules).status, 0); }
  finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test('rejects a capsule receipt pointing at a different dependency view or store', () => {
  const value = capsuleFixture();
  try {
    fs.writeFileSync(value.marker, JSON.stringify({ ...value.receipt, dependenciesDir: '/another/view' }));
    assert.notEqual(usable(value.modules).status, 0);
    fs.writeFileSync(value.marker, JSON.stringify({ ...value.receipt, virtualStoreDir: '/another/store' }));
    assert.notEqual(usable(value.modules).status, 0);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

function rendererFixture({ missingTsx = false, brokenTsx = false, missingCli = false, missingPlaywright = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-renderer-receipt-'));
  const webAdmin = path.join(root, 'web-admin');
  if (!missingTsx) {
    write(webAdmin, 'node_modules/.bin/tsx', brokenTsx ? '#!/bin/sh\nexit 3\n' : '#!/bin/sh\necho tsx 4.22.4\n', 0o755);
  }
  if (!missingCli) write(webAdmin, 'app/framework/smart/report-export/cli.ts', 'export {};\n');
  if (!missingPlaywright) {
    write(webAdmin, 'node_modules/@playwright/test/package.json', JSON.stringify({ name: '@playwright/test', version: '1.0.0', main: 'index.js' }));
    write(webAdmin, 'node_modules/@playwright/test/index.js', 'module.exports = {};\n');
  }
  return webAdmin;
}
function receipt(webAdmin) {
  return spawnSync('bash', ['-c', 'source "$1"; web_admin_report_renderer_receipt "$2"', 'bash', helper, webAdmin], { encoding: 'utf8' });
}
test('emits the indexed renderer receipt when prerequisites are co-located', () => {
  const webAdmin = rendererFixture();
  try {
    const r = receipt(webAdmin);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.deepEqual(lines.map(l => l.split('=')[0]), [
      'AURABOOT_REPORT_EXPORT_RENDERER_ENABLED',
      'AURABOOT_REPORT_EXPORT_RENDERER_COMMAND_0',
      'AURABOOT_REPORT_EXPORT_RENDERER_COMMAND_1',
      'AURABOOT_REPORT_EXPORT_RENDERER_TIMEOUT_SECONDS',
    ]);
    assert.match(lines[1], /node_modules\/\.bin\/tsx$/);
    assert.match(lines[2], /report-export\/cli\.ts$/);
  } finally { fs.rmSync(webAdmin, { recursive: true, force: true }); }
});
for (const [name, flag] of [
  ['missing tsx', { missingTsx: true }],
  ['non-runnable tsx', { brokenTsx: true }],
  ['missing cli.ts', { missingCli: true }],
  ['missing @playwright/test', { missingPlaywright: true }],
]) test(`refuses the renderer receipt on ${name}`, () => {
  const webAdmin = rendererFixture(flag);
  try { assert.notEqual(receipt(webAdmin).status, 0); }
  finally { fs.rmSync(webAdmin, { recursive: true, force: true }); }
});

// Exercise the actual provisioning function without starting the backend.
const stackScript = new URL('./oss-golden-stack.sh', import.meta.url).pathname;
function shellFunction(name) {
  const lines = fs.readFileSync(stackScript, 'utf8').split('\n');
  const start = lines.findIndex(line => line.startsWith(`${name}() {`));
  assert.ok(start >= 0, `oss-golden-stack.sh must define ${name}()`);
  const end = lines.findIndex((line, index) => index > start && line === '}');
  assert.ok(end > start, `${name}() must be closed`);
  return lines.slice(start, end + 1).join('\n');
}

function checkout(t) {
  const value = fixture();
  t.after(() => fs.rmSync(value.root, { recursive: true, force: true }));
  const lock = JSON.stringify({ lockfileVersion: '9.0', importers: { '.': {}, 'web-admin': {} },
    packages: {}, snapshots: {} });
  write(value.root, 'pnpm-lock.yaml', lock);
  write(value.root, 'node_modules/.pnpm/lock.yaml', lock);
  write(value.root, 'node_modules/yaml/index.js', 'exports.parse = JSON.parse;');
  fs.mkdirSync(path.join(value.root, 'logs'));
  return value;
}

function provision({ root }) {
  return spawnSync('bash', ['-ec', [
    'source "$1"; REPO_ROOT="$2"; DEV=runtime',
    'die() { echo "$*" >&2; exit 1; }',
    'log() { :; }',
    'runtime() {',
    '  [ "$4" = "$REPO_ROOT/web-admin" ] || return 1',
    '  [ "$6" != corepack ] || return 0',
    '  [ "$*" = "run test --workdir $REPO_ROOT/web-admin -- pnpm --filter auraboot-app... install --frozen-lockfile --reporter=append-only" ] || return 1',
    '  [ ! -L "$4/node_modules" ] && [ ! -e "$4/node_modules" ] || return 1',
    '  mv "$REPO_ROOT/prepared" "$4/node_modules"',
    '}',
    shellFunction('ensure_web_admin_dependencies'),
    'ensure_web_admin_dependencies test "$REPO_ROOT"',
  ].join('\n'), 'bash', helper, root], { encoding: 'utf8' });
}

for (const state of ['missing', 'borrowed', 'dangling']) {
  test(`provisions local dependencies when the view is ${state}`, t => {
    const local = checkout(t);
    const other = checkout(t);
    fs.renameSync(local.modules, path.join(local.root, 'prepared'));
    if (state === 'borrowed') fs.symlinkSync(other.modules, local.modules);
    if (state === 'dangling') fs.symlinkSync(path.join(other.root, 'gone'), local.modules);
    const result = provision(local);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fs.lstatSync(local.modules).isDirectory());
    assert.equal(usable(other.modules).status, 0);
    // A second launch has no prepared install available and must reuse the local one.
    assert.equal(provision(local).status, 0);
  });
}

test('never overwrites a real directory with a mismatched lock', t => {
  const local = checkout(t);
  write(local.root, 'pnpm-lock.yaml', '{}');
  assert.match(provision(local).stderr, /refusing to replace a real directory/);
  assert.ok(fs.lstatSync(local.modules).isDirectory());
});

test('refuses to install through a borrowed workspace store', t => {
  const local = checkout(t);
  const other = checkout(t);
  const store = path.join(local.root, 'node_modules/.pnpm');
  fs.renameSync(store, store + '-saved');
  fs.symlinkSync(path.join(other.root, 'node_modules/.pnpm'), store);
  assert.match(provision(local).stderr, /refusing to install through a linked/);
  assert.equal(provision(other).status, 0);
});

test('fresh launch and retained resume never select a sibling dependency view', () => {
  const stack = fs.readFileSync(stackScript, 'utf8');
  assert.doesNotMatch(stack, /node_modules_seed|ln -s.*node_modules/);
  assert.match(shellFunction('cmd_resume_retained'), /web_admin_node_modules_matches_checkout/);
  assert.doesNotMatch(shellFunction('cmd_destroy'), /web-admin\/node_modules/);
});
