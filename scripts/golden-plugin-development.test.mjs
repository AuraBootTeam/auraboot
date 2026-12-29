import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function run(script) {
  return spawnSync('bash', ['-euc', 'source ./lib/golden-plugin-development.sh\n' + script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8'
  });
}

test('a scoped import is an explicit subset of the backend selection', () => {
  for (const [name, ok] of [['planning', true], ['unknown', false], ['--help', false], ['planning,other', false]]) {
    const result = run(`import_plugins=(planning other); import_only=(${name}); golden_validate_import_selection`);
    assert.equal(result.status === 0, ok, result.stderr);
  }
});

test('build once per Gradle root and propagate a standalone failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin groups '));
  try {
    for (const name of ['one','two','standalone']) {
      const path = join(dir, name === 'standalone' ? 'ext' : 'plugins', name, 'backend');
      mkdirSync(path, {recursive:true});
      writeFileSync(join(path,'build.gradle'),'');
    }
    mkdirSync(join(dir,'logs'));
    writeFileSync(join(dir,'plugins/settings.gradle'), "rootProject.name = 'auraboot-plugins'");
    const script = `
sd='${dir}'
DEV=managed REPO_ROOT="$sd" runtime_name=test platform_plugin_api_jar=api platform_runtime_jar=app
log() { :; }
managed() { echo "$@" >&3; [[ "$*" != *ext/standalone* ]] || return "$fail"; }
spec() { printf '%s\\t%s\\t%s/backend\\tunused' "$1" "$sd/$2/$1" "$sd/$2/$1"; }
golden_build_plugin_groups "$(spec one plugins)" "$(spec standalone ext)" "$(spec two plugins)" 3>&1`;
    for (const code of [0,1]) {
      const result = run('fail='+code+'\n'+script);
      assert.equal(result.status,code,result.stderr);
      const lines=result.stdout.trim().split('\n');
      assert.equal(lines.length,2);
      assert.match(lines[0],/:one:backend:jar :two:backend:jar/);
      assert.match(lines[1],/ext\/standalone\/backend .*--no-build-cache jar/);
      assert.doesNotMatch(result.stdout,/\bclean\b/);
      for (const line of lines) assert.match(line,/-PplatformPluginApiJar=api -PplatformRuntimeJar=app/);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a retained import keeps the full staging list and follows its dependency order', () => {
  const result = run(`import_plugins=(base planning schedule); import_only=(schedule base schedule)
golden_validate_import_selection
echo "${'\x24'}{import_only[*]}|${'\x24'}{import_plugins[*]}"`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'base schedule|base planning schedule');
});

test('slow development boot can pass after 150s without extending verification or accepting nested UP', () => {
  for (const [mode, ready, ok] of [['development', 180, true], ['verification', 180, false], ['development', 610, false]]) {
    const result = run(`
log() { echo "$*"; }
sleep() { SECONDS=$((SECONDS + $1)); }
curl() {
  if (( SECONDS >= ${ready} )); then echo '{"status":"UP"}'
  else echo '{"status":"DOWN","components":{"db":{"status":"UP"}}}'; fi
}
SECONDS=0
golden_wait_backend 6638 $$ ${mode}`);
    assert.equal(result.status === 0, ok, result.stderr);
  }
});

test('readiness stops before polling a dead JVM', () => {
  const result = run('log() { echo "$*"; }; kill() { return 1; }; golden_wait_backend 6638 123 development');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /exited before readiness/);
});
