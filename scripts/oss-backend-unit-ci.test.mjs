import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import {inspectMemoryBudget,resourceArguments} from './lib/backend-ci-resources.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.join(here, 'oss-backend-unit-ci.sh');
const composeOverride = path.join(here, '..', 'docker-compose.oss-backend-ci.override.yml');
const gradleBuild = path.join(here, '..', 'platform', 'build.gradle');
const source = readFileSync(runner, 'utf8');
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('every repository Compose input exists in a clean checkout', () => {
  const inputs = [...source.matchAll(/-f "\$PROJECT_ROOT\/([^"]+)"/g)].map(match => match[1]);
  assert.ok(inputs.length > 0, 'runner must declare its Compose inputs');
  for (const input of inputs) {
    const file = path.join(here, '..', input);
    assert.ok(existsSync(file), `missing clean-checkout Compose input: ${input}`);
    assert.ok(statSync(file).isFile(), `Compose input must be a regular file: ${input}`);
  }
});

test('backend CI runner is executable and owns its complete infrastructure lifecycle', () => {
  assert.ok(statSync(runner).mode & 0o100);
  assert.doesNotMatch(source, /docker-compose\.skills-c2\.override\.yml/);
  assert.match(source, /config --quiet/);
  const composeInputs = [...source.matchAll(/-f "\$PROJECT_ROOT\/([^"]+)"/g)];
  assert.equal(composeInputs.length, 1);
  for (const match of composeInputs) {
    assert.ok(statSync(path.join(here, '..', match[1])).isFile(), `Compose input must exist: ${match[1]}`);
  }
  assert.match(source, /up -d --wait postgres redis kafka/);
  assert.match(source, /runtime retained: stop_status=%s network_status=%s compose_project=/);
  assert.match(source, /COMPOSE_PROJECT="aura-ci-oss-backend-\$RUNTIME_TOKEN"/);
  assert.match(source, /free_port 25000 25999/);
  assert.match(source, /free_port 26000 26999/);
  assert.match(source, /free_port 27000 27999/);
  assert.doesNotMatch(source, /down --volumes --remove-orphans/);
  assert.match(source, /docker compose "\$\{COMPOSE_ARGS\[@\]\}" stop/);
  assert.match(source, /docker network disconnect -f "\$\{COMPOSE_PROJECT\}_default"/);
  assert.match(source, /docker network rm "\$\{COMPOSE_PROJECT\}_default"/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /PostgreSQL init process complete; ready for start up\./);
  assert.match(source, /pg_isready -U auraboot -d aura_boot/);
});

test('backend CI runner migrates a blank database from the Flyway source of truth', () => {
  const override = readFileSync(composeOverride, 'utf8');

  assert.match(source, /docker-compose\.oss-backend-ci\.override\.yml/);
  assert.doesNotMatch(source, /-f "\$PROJECT_ROOT\/docker-compose\.yml"/);
  assert.doesNotMatch(override, /docker-entrypoint-initdb\.d|container_name:/);
  assert.match(override, /skills_c2_postgres_data:\/var\/lib\/postgresql\/data/);
  assert.doesNotMatch(override, /container_name:|!override/);
  assert.doesNotMatch(override, /schema-current\.sql/);
  assert.match(source, /flyway\/flyway:12\.8\.1/);
  assert.match(source, /-locations=filesystem:\/flyway\/sql/);
  assert.match(source, /-table=ab_flyway_schema_history/);
  assert.match(source, /-baselineOnMigrate=false/);
  assert.match(source, /-validateMigrationNaming=true/);
  assert.match(source, /-cleanDisabled=true/);
  assert.match(source, /migrate/);
  assert.match(source, /validate/);
});

test('backend CI runner proves required platform seed rows before Gradle tests', () => {
  for (const table of [
    'ab_object_alias',
    'ab_agent_capability',
    'ab_login_application',
    'ab_login_channel',
    'ab_login_channel_auth_method',
    'ab_billing_resource_catalog',
  ]) {
    assert.match(source, new RegExp(escapeRegex(table)));
  }
  assert.match(source, /platform seed verification failed/);
});

test('backend CI runner provisions the lockfile-pinned Playwright Chromium golden dependency', () => {
  assert.match(source, /web-admin\/node_modules\/\.bin\/playwright/);
  assert.match(source, /VERSION_ID:-.*26\.04/);
  assert.match(source, /PLAYWRIGHT_HOST_PLATFORM_OVERRIDE="ubuntu24\.04-x64"/);
  assert.match(source, /PLAYWRIGHT_HOST_PLATFORM_OVERRIDE="ubuntu24\.04-arm64"/);
  assert.match(source, /"\$PLAYWRIGHT_CLI" install chromium/);
  assert.match(source, /playwright-install\.log/);
  assert.match(source, /cannot install lockfile-pinned Playwright Chromium/);
});

test('backend CI runner pre-pulls every fixed and Testcontainers image', () => {
  for (const image of [
    'pgvector/pgvector:pg16',
    'redis:7-alpine',
    'postgres:16',
    'mysql:8.0.39',
    'mysql:8.0',
    'confluentinc/cp-kafka:7.5.0',
    'tdengine/tdengine:3.3.4.3',
    'testcontainers/ryuk:0.12.0',
    'flyway/flyway:12.8.1',
  ]) {
    assert.match(source, new RegExp(escapeRegex(image)));
  }
  assert.match(source, /timeout 10m docker pull "\$image" \|\| environment_invalid/);
});

test('backend CI runner preserves Gradle product-test exit status', () => {
  assert.match(source, /root_test_status=\$\?/);
  assert.match(source, /bootstrap_test_status=\$\?/);
  assert.match(source, /exit "\$gradle_status"/);
  assert.doesNotMatch(source, /platform\/gradlew[^\n]*\|\| environment_invalid/);
});

test('CI Compose override owns ports, containers and an empty PostgreSQL volume', () => {
  // Parse Compose sequence tags as ordinary sequences for structural checks;
  // the Linux runner validates actual merge semantics with Compose itself.
  const config = YAML.parse(readFileSync(composeOverride, 'utf8').replace(/!override[ \t]*/g, ''));
  const { postgres, redis } = config.services;
  assert.deepEqual(postgres.volumes, ['skills_c2_postgres_data:/var/lib/postgresql/data']);
  assert.deepEqual(postgres.environment, {
    POSTGRES_DB: 'aura_boot', POSTGRES_USER: 'auraboot', POSTGRES_PASSWORD: 'auraboot_dev',
  });
  assert.equal(postgres.container_name, undefined);
  assert.match(postgres.ports[0], /AURA_OSS_CI_POSTGRES_PORT:\?.*:5432/);
  assert.equal(redis.container_name, undefined);
  assert.match(redis.ports[0], /AURA_OSS_CI_REDIS_PORT:\?.*:6379/);
  assert.equal(redis.profiles, undefined);
  assert.deepEqual(redis.volumes, ['oss_ci_redis_data:/data']);
  assert.equal(config.networks.default.external, true);
  assert.match(config.networks.default.name, /AURA_OSS_CI_NETWORK:\?/);
});

test('backend CI runner keeps external DashScope checks out unless explicitly requested', () => {
  assert.match(source, /AURA_CI_INCLUDE_DASHSCOPE_LIVE:-0/);
  assert.match(source, /unset DASHSCOPE_API_KEY/);
  assert.match(source, /DashScope live checks disabled/);
});

test('backend CI runner executes isolated bootstrap verification only after the shared suite', () => {
  const buildSource = readFileSync(gradleBuild, 'utf8');
  assert.match(source, /run_backend_gradle aura_boot --continue cleanTest test/);
  assert.match(source, /createdb -U auraboot "\$BOOTSTRAP_DATABASE"/);
  assert.match(source, /AURA_BOOTSTRAP_ISOLATED_DATABASE=1/);
  assert.match(source, /run_backend_gradle aura_boot --continue bootstrapBillingAccountTest/);
  assert.match(source, /gradle_status=\$root_test_status/);
  assert.match(source, /gradle_status=\$bootstrap_test_status/);
  const fixture = readFileSync(path.join(here, '..', 'platform/platform-app/src/test/java/com/auraboot/framework/saas/bootstrap/BootstrapBillingAccountIT.java'), 'utf8');
  assert.match(fixture, /SELECT current_database\(\)/);
  assert.match(fixture, /bootstrap progress must not be inherited/);
  assert.doesNotMatch(fixture, /TRUNCATE TABLE|DELETE FROM|@AfterEach/);
  assert.match(buildSource, /excludeTags 'destructive-bootstrap'/);
  assert.match(buildSource, /mustRunAfter tasks\.named\('test'\)/);
  assert.match(buildSource, /outputs\.upToDateWhen \{ false \}/);
});

test('bootstrap task has a separately migrated database and refuses implicit shared URLs', () => {
  const buildSource = readFileSync(gradleBuild, 'utf8');
  const fixture = readFileSync(path.join(here, '..', 'platform', 'platform-app', 'src', 'test', 'java',
    'com', 'auraboot', 'framework', 'saas', 'bootstrap', 'BootstrapBillingAccountIT.java'), 'utf8');
  assert.match(source, /createdb -U auraboot "\$BOOTSTRAP_DATABASE"/);
  assert.match(source, /run_flyway migrate "\$BOOTSTRAP_DATABASE"/);
  assert.match(source, /run_flyway validate "\$BOOTSTRAP_DATABASE"/);
  assert.match(source, /BOOTSTRAP_TEST_DATABASE_URL="jdbc:postgresql:[^\n]+\$\{BOOTSTRAP_DATABASE\}/);
  assert.match(buildSource, /BOOTSTRAP_TEST_DATABASE_URL must identify/);
  assert.match(fixture, /bootstrap verification requires its own blank migrated database/);
  assert.doesNotMatch(fixture, /TRUNCATE TABLE|DELETE FROM|reset-db\.sh/);
});

test('ArchUnit uses a copy of the committed store without refreezing new violations', () => {
  const buildSource = readFileSync(gradleBuild, 'utf8');
  assert.match(buildSource, /archunit\/\$\{name\}/);
  assert.match(buildSource, /from architectureBaseline/);
  assert.match(buildSource, /archunit\.freeze\.store\.default\.allowStoreCreation', 'false'/);
  assert.match(buildSource, /archunit\.freeze\.refreeze', 'false'/);
});

test('backend CI runner points fixed-stack tests at runtime-owned host ports', () => {
  assert.match(source, /TEST_DATABASE_URL="jdbc:postgresql:\/\/127\.0\.0\.1:\$\{AURA_OSS_CI_POSTGRES_PORT\}\/\$\{database\}/);
  assert.match(source, /TEST_DATABASE_USERNAME='auraboot'/);
  assert.match(source, /TEST_DATABASE_PASSWORD='auraboot_dev'/);
  assert.match(source, /SPRING_DATASOURCE_URL="jdbc:postgresql:\/\/127\.0\.0\.1:\$\{AURA_OSS_CI_POSTGRES_PORT\}\/\$\{database\}/);
  assert.match(source, /SPRING_DATASOURCE_USERNAME='auraboot'/);
  assert.match(source, /SPRING_DATASOURCE_PASSWORD='auraboot_dev'/);
  assert.match(source, /SPRING_DATA_REDIS_HOST='127\.0\.0\.1'/);
  assert.match(source, /SPRING_DATA_REDIS_PORT="\$AURA_OSS_CI_REDIS_PORT"/);
  assert.match(source, /TEST_EXPECTED_DATABASE="\$database"/);
  assert.match(source, /TEST_REDIS_DATABASE='0'/);
  assert.match(source, /SPRING_DATA_REDIS_DATABASE='0'/);
  assert.match(source, /SPRING_DATA_REDIS_URL="redis:\/\/127\.0\.0\.1:\$AURA_OSS_CI_REDIS_PORT"/);
  assert.match(source, /SPRING_KAFKA_BOOTSTRAP_SERVERS="127\.0\.0\.1:\$AURA_OSS_CI_KAFKA_PORT"/);
  assert.match(source, /AURA_CI_REQUIRE_KAFKA='1'/);
  assert.match(source, /AURA_CI_KAFKA_BOOTSTRAP_SERVERS="127\.0\.0\.1:\$AURA_OSS_CI_KAFKA_PORT"/);
});

test('backend CI override provisions a required native Kafka broker', () => {
  const override = readFileSync(composeOverride, 'utf8');
  assert.match(override, /kafka:/);
  assert.match(override, /confluentinc\/cp-kafka:7\.5\.0/);
  assert.match(override, /AURA_OSS_CI_KAFKA_PORT/);
  assert.match(override, /EXTERNAL:\/\/0\.0\.0\.0:19092/);
  assert.match(override, /INTERNAL:\/\/kafka:9092/);
  assert.match(override, /KAFKA_INTER_BROKER_LISTENER_NAME: INTERNAL/);
  assert.match(override, /kafka-topics --bootstrap-server localhost:9092 --list/);
});

function allocateWithDocker(t, mode) {
  const artifacts = mkdtempSync(path.join(tmpdir(), 'oss-ci-network-contract-'));
  t.after(() => rmSync(artifacts, { recursive: true, force: true }));
  const allocator = source.match(/create_isolated_network\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(allocator, 'runner must allocate an explicit subnet before Compose');
  return spawnSync('bash', ['-c', `
    COMPOSE_PROJECT=own-contract
    AURA_OSS_CI_NETWORK=own-contract_default
    NETWORK_CREATED=false
    calls=0
    SCRIPT_DIR=/contract
    node() { printf '10.240.%s.0/24\\n' "$calls"; }
    environment_invalid() { printf '%s\\n' "$*" >&2; printf 'calls=%s\\n' "$calls"; exit 2; }
    docker() {
      calls=$((calls + 1))
      printf '%s\\n' "$*" >> "$ARTIFACTS/commands.txt"
      if [[ "$MODE" == unexpected ]]; then printf 'permission denied\\n' >&2; return 1; fi
      if [[ "$MODE" == exhausted || "$calls" == 1 ]]; then
        printf 'Error response from daemon: Pool overlaps with other one on this address space\\n' >&2
        return 1
      fi
      printf 'created-network-id\\n'
    }
    ${allocator}
    create_isolated_network
    printf 'created=%s calls=%s\\n' "$NETWORK_CREATED" "$calls"
    cat "$ARTIFACTS/commands.txt"
  `], { encoding: 'utf8', env: { ...process.env, ARTIFACTS: artifacts, MODE: mode } });
}

test('CI network allocation advances only after overlap and Compose uses the owned external network', t => {
  const result = allocateWithDocker(t, 'overlap');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /created=true calls=2/);
  assert.match(result.stdout, /network create --subnet 10\.240\.1\.0\/24 --label aura\.ci\.compose-project=own-contract own-contract_default/);
  const compose = readFileSync(composeOverride, 'utf8');
  assert.match(compose, /networks:\s+default:\s+external: true\s+name: "\$\{AURA_OSS_CI_NETWORK:\?/);
  assert.ok(source.indexOf('\ncreate_isolated_network\n') < source.indexOf('up -d --wait postgres redis kafka'));
  assert.match(source, /if \[\[ "\$NETWORK_CREATED" == true \]\]; then/);
});

test('an exhausted explicit network pool fails environment-invalid without claiming creation', t => {
  const result = allocateWithDocker(t, 'exhausted');
  assert.equal(result.status, 2);
  assert.match(result.stdout, /calls=256/);
  assert.match(result.stderr, /no free isolated CI network/);
  assert.doesNotMatch(result.stdout, /created=true/);
});

test('unexpected Docker errors fail immediately instead of being retried as subnet collisions', t => {
  const result = allocateWithDocker(t, 'unexpected');
  assert.equal(result.status, 2);
  assert.match(result.stdout, /calls=1/);
  assert.match(result.stderr, /isolated network creation failed/);
});

function cleanupWithDocker(t, { created, stopFails = false, releaseFails = false, initialStatus }) {
  const artifacts = mkdtempSync(path.join(tmpdir(), 'oss-ci-cleanup-contract-'));
  t.after(() => rmSync(artifacts, { recursive: true, force: true }));
  const cleanup = source.match(/cleanup\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(cleanup, 'runner must retain cleanup evidence');
  const result = spawnSync('bash', ['-c', `
    set -uo pipefail
    COMPOSE_PROJECT=own-cleanup
    SCRIPT_DIR=/contract
    PROJECT_ROOT=/contract/source
    AURA_CI_JOB_ID=own-cleanup
    python3() { return 0; }
    COMPOSE_ARGS=(-p "$COMPOSE_PROJECT")
    docker() {
      printf '%s\\n' "$*" >> "$ARTIFACTS/commands.txt"
      if [[ "$*" == 'compose -p own-cleanup ps -aq' ]]; then printf 'own-container\\n'; fi
      if [[ "$*" == 'compose -p own-cleanup stop' && "$STOP_FAILS" == true ]]; then
        printf 'stop failure fixture\\n' >&2; return 1
      fi
      if [[ "$*" == 'network rm own-cleanup_default' && "$RELEASE_FAILS" == true ]]; then
        printf 'active endpoints fixture\\n' >&2; return 1
      fi
      return 0
    }
    ${cleanup}
    (exit "$INITIAL_STATUS")
    cleanup
  `], { encoding: 'utf8', env: {
    ...process.env, ARTIFACTS: artifacts, NETWORK_CREATED: String(created),
    STOP_FAILS: String(stopFails), RELEASE_FAILS: String(releaseFails), INITIAL_STATUS: String(initialStatus),
  } });
  return { ...result, artifacts, commands: readFileSync(path.join(artifacts, 'commands.txt'), 'utf8') };
}

test('cleanup reports released only after Docker confirms removal and preserves a product failure', t => {
  const result = cleanupWithDocker(t, { created: true, initialStatus: 1 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /stop_status=stopped network_status=released/);
  assert.match(result.commands, /network disconnect -f own-cleanup_default own-container/);
  assert.match(result.commands, /network rm own-cleanup_default/);
  assert.doesNotMatch(result.commands, /down|prune|foreign/);
});

test('cleanup does not claim release or touch a network when allocation never succeeded', t => {
  const result = cleanupWithDocker(t, { created: false, initialStatus: 2 });
  assert.equal(result.status, 2);
  assert.match(result.stdout, /network_status=not-created/);
  assert.doesNotMatch(result.commands, /network (disconnect|rm)/);
});

test('cleanup retains stop and release errors without turning them into a successful release claim', t => {
  const result = cleanupWithDocker(t, { created: true, stopFails: true, releaseFails: true, initialStatus: 0 });
  assert.equal(result.status, 2, 'a successful test run cannot hide incomplete owned cleanup');
  assert.match(result.stdout, /stop_status=stop-failed network_status=release-failed/);
  assert.match(readFileSync(path.join(result.artifacts, 'compose-stop.log'), 'utf8'), /stop failure fixture/);
  assert.match(readFileSync(path.join(result.artifacts, 'network-release.log'), 'utf8'), /active endpoints fixture/);
  assert.doesNotMatch(result.stdout, /network_status=released|network released/);
});

for (const [initialStatus, stopFails, releaseFails, expected] of [
  [0, true, false, 2], [0, false, true, 2], [1, true, true, 1], [2, true, true, 2],
]) {
  test(`owned cleanup preserves failure ${initialStatus}, stop=${stopFails}, release=${releaseFails}`, t => {
    const result = cleanupWithDocker(t, { created: true, initialStatus, stopFails, releaseFails });
    assert.equal(result.status, expected);
    assert.match(result.stderr, /owned infrastructure cleanup incomplete/);
    assert.doesNotMatch(result.commands, /down|prune|foreign/);
  });
}

for (const [sharedStatus, bootstrapStatus, expected] of [[0, 0, 0], [1, 0, 1], [0, 1, 1], [2, 1, 2]]) {
  test(`independent bootstrap preserves statuses ${sharedStatus}/${bootstrapStatus}`, t => {
    const artifacts = mkdtempSync(path.join(tmpdir(), 'oss-ci-status-contract-'));
    t.after(() => rmSync(artifacts, { recursive: true, force: true }));
    const calls = source.slice(source.indexOf('if (( ${#FOCUSED_TEST_ARGUMENTS[@]} > 0 )); then'), source.indexOf('# Both task exit codes'));
    const result = spawnSync('bash', ['-c', `
      BOOTSTRAP_DATABASE=aura_boot_bootstrap_contract
      FOCUSED_TEST_ARGUMENTS=()
      run_backend_gradle() {
        printf '%s\\n' "$*"
        if [[ "$*" == *bootstrapBillingAccountTest ]]; then return "$BOOTSTRAP_STATUS"; fi
        return "$SHARED_STATUS"
      }
      ${calls}
      exit "$gradle_status"
    `], { encoding: 'utf8', env: { ...process.env, ARTIFACTS: artifacts, SHARED_STATUS: String(sharedStatus), BOOTSTRAP_STATUS: String(bootstrapStatus) } });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stdout, /aura_boot --continue cleanTest test/);
    assert.match(result.stdout, /aura_boot --continue bootstrapBillingAccountTest/);
  });
}

test('bootstrap fixture requires fresh state and preserves immutable tenant bindings', () => {
  const fixture = readFileSync(path.join(here, '../platform/platform-app/src/test/java/com/auraboot/framework/saas/bootstrap/BootstrapBillingAccountIT.java'), 'utf8');
  assert.match(fixture, /SELECT COUNT\(\*\) FROM ab_tenant/);
  assert.match(fixture, /bootstrap result: %s/);
  assert.match(fixture, /SELECT billing_account_id FROM ab_tenant WHERE id = \?/);
  assert.doesNotMatch(fixture, /TRUNCATE|DELETE FROM|cleanupBootstrapRows|@Disabled|Assumptions/);
  const build = readFileSync(gradleBuild, 'utf8');
  assert.match(build, /systemProperty 'allure.results.directory', retainedAllure/);
  assert.match(source, /warning: unable to copy Allure results/);
});

function memoryFixture(t) {
  const root=mkdtempSync(path.join(tmpdir(),'backend-memory-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const [directory,current,high,max] of [['parent',2,16,18],['parent/agent',0.5,10,14]]) {
    const folder=path.join(root,directory);mkdirSync(folder,{recursive:true});
    for(const [file,value] of Object.entries({'memory.current':current,'memory.high':high,'memory.max':max}))
      writeFileSync(path.join(folder,file),String(value*1024**3)+'\n');
    writeFileSync(path.join(folder,'memory.stat'),'file 0\ninactive_file 0\nfile_dirty 0\nfile_writeback 0\nfile_mapped 0\nshmem 0\nkernel 0\nslab 0\nslab_reclaimable 0\n');
  }
  return {root,membership:'0::/parent/agent\n'};
}
test('CI JVM admission accounts for every finite ancestor soft and hard limit before execution',t=>{
  const input=memoryFixture(t),plan=inspectMemoryBudget(input);
  assert.equal(plan.requiredBytes,String(9*1024**3));assert.equal(plan.admitted,true);
  assert.equal(plan.limits.length,4);assert.equal(plan.kernelLimitsChanged,false);
  assert.equal(plan.testDenominatorChanged,false);
  writeFileSync(path.join(input.root,'parent/memory.current'),String(13*1024**3));
  assert.equal(inspectMemoryBudget(input).admitted,false,'parent soft limit must block even with free child capacity');
  writeFileSync(path.join(input.root,'parent/memory.high'),'max');
  assert.equal(inspectMemoryBudget(input).admitted,false,'parent hard limit must still block');
  writeFileSync(path.join(input.root,'parent/memory.max'),'max');
  assert.equal(inspectMemoryBudget(input).admitted,true);
  writeFileSync(path.join(input.root,'parent/agent/memory.current'),String(5*1024**3));
  assert.equal(inspectMemoryBudget(input).admitted,false,'existing child usage must be included');
});
test('only clean unmapped file pages release budget; anonymous and protected pages still block',t=>{
  const input=memoryFixture(t),folder=path.join(input.root,'parent/agent'),gib=1024**3;
  writeFileSync(path.join(folder,'memory.current'),String(4*gib));
  const stats=overrides=>Object.entries({file:3*gib,inactive_file:2*gib,file_dirty:0,file_writeback:0,file_mapped:0,shmem:0,kernel:0,slab:0,slab_reclaimable:0,...overrides})
    .map(([key,value])=>`${key} ${value}`).join('\n')+'\n';
  writeFileSync(path.join(folder,'memory.stat'),stats({}));
  let plan=inspectMemoryBudget(input);assert.equal(plan.admitted,true);
  assert.equal(plan.requiredBytes,String(9*gib));assert.equal(plan.accounting,'protected-working-set-v2');
  const soft=plan.limits.find(row=>row.directory===folder&&row.file==='memory.high');
  assert.equal(soft.rawAvailableBytes,String(6*gib));assert.equal(soft.reclaimableFileBytes,String(3*gib));
  assert.equal(soft.protectedBytes,String(1*gib));assert.equal(soft.availableBytes,String(9*gib));
  for(const key of ['file_dirty','file_writeback','file_mapped','shmem']) {
    writeFileSync(path.join(folder,'memory.stat'),stats({[key]:3*gib}));
    assert.equal(inspectMemoryBudget(input).admitted,false,`${key} pages cannot fund the JVM reservation`);
  }
  writeFileSync(path.join(folder,'memory.stat'),stats({file:0,inactive_file:0}));
  assert.equal(inspectMemoryBudget(input).admitted,false,'anonymous residency remains occupied');
  writeFileSync(path.join(folder,'memory.stat'),stats({}));
  writeFileSync(path.join(input.root,'parent/memory.current'),String(13*gib));
  assert.equal(inspectMemoryBudget(input).admitted,false,'child file cache cannot fund a busy parent');
});
test('missing, duplicate, malformed or inconsistent file accounting cannot assume reclaimable capacity',t=>{
  const input=memoryFixture(t),file=path.join(input.root,'parent/agent/memory.stat');
  const original=readFileSync(file,'utf8');
  for(const invalid of [original.replace('file_dirty 0\n',''),original+'file 0\n',original.replace('file 0','file max'),
    original.replace('inactive_file 0','inactive_file 1')]) {
    writeFileSync(file,invalid);assert.throws(()=>inspectMemoryBudget(input),/kernel.*statistics/);
  }
  rmSync(file);assert.throws(()=>inspectMemoryBudget(input),/ENOENT/);
});
test('only explicitly reclaimable kernel slab can fund the unchanged full test heap',t=>{
  const input=memoryFixture(t),folder=path.join(input.root,'parent/agent'),gib=1024**3;
  writeFileSync(path.join(folder,'memory.current'),String(2*gib));
  const stats=reclaimable=>`file 0\ninactive_file 0\nfile_dirty 0\nfile_writeback 0\nfile_mapped 0\nshmem 0\nkernel ${2*gib}\nslab ${2*gib}\nslab_reclaimable ${reclaimable}\n`;
  writeFileSync(path.join(folder,'memory.stat'),stats(gib));
  const plan=inspectMemoryBudget(input),soft=plan.limits.find(row=>row.directory===folder&&row.file==='memory.high');
  assert.equal(plan.resources.testHeapMiB,6144,'preserve the original six-GiB complete-suite heap');
  assert.equal(plan.requiredBytes,String(9*gib));assert.equal(plan.admitted,true);
  assert.equal(soft.reclaimableSlabBytes,String(gib));assert.equal(soft.protectedBytes,String(gib));
  writeFileSync(path.join(folder,'memory.stat'),stats(0));
  assert.equal(inspectMemoryBudget(input).admitted,false,'in-use kernel memory remains occupied');
  writeFileSync(path.join(folder,'memory.stat'),stats(3*gib));
  assert.throws(()=>inspectMemoryBudget(input),/kernel slab/);
});
test('unknown or incomplete memory boundaries fail closed without assuming an unlimited worker',t=>{
  const input=memoryFixture(t);
  for(const membership of ['1:memory:/parent/agent','0::/../escape','0::/parent/agent\n0::/parent'])
    assert.throws(()=>inspectMemoryBudget({...input,membership}));
  writeFileSync(path.join(input.root,'parent/agent/memory.max'),'invalid');
  assert.throws(()=>inspectMemoryBudget(input),/Invalid kernel/);
  rmSync(path.join(input.root,'parent/agent/memory.max'));
  assert.throws(()=>inspectMemoryBudget(input),/ENOENT/);
});
test('both original Gradle tasks receive the admitted argument vector without changing their cases or exit status',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'backend-jvm-arguments-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(path.join(root,'platform'));
  const wrapper=path.join(root,'platform/gradlew');
  writeFileSync(wrapper,'#!/usr/bin/env node\nconsole.log(JSON.stringify({args:process.argv.slice(2),database:process.env.TEST_EXPECTED_DATABASE,tsdb:[process.env.IOT_TDENGINE_IT_PORT,process.env.IOT_TDENGINE_IT_TESTCONTAINERS,process.env.IOT_TSPORT_IT_REAL],redis:process.env.TEST_REDIS_DATABASE,springRedis:process.env.SPRING_DATA_REDIS_DATABASE,storage:process.env.AURA_FILE_STORAGE_PATH,evidence:process.env.AURA_EVIDENCE_ROOT}));process.exit(process.argv.includes("bootstrapBillingAccountTest")?23:0);\n',{mode:0o755});
  const run=source.match(/run_backend_gradle\(\) \{[\s\S]*?\n\}/)?.[0];assert.ok(run);
  const parser=source.slice(source.indexOf('RESOURCE_ARGUMENTS=()'),source.indexOf('\nrun_backend_gradle()'));
  assert.ok(parser.includes('incomplete bounded JVM arguments'));
  const argv=resourceArguments();
  const quoted=value=>"'"+value.replaceAll("'","'\\''")+"'";
  const result=spawnSync('bash',['-c',`set -uo pipefail
    AURA_OSS_CI_POSTGRES_PORT=25000 AURA_OSS_CI_REDIS_PORT=26000 AURA_OSS_CI_KAFKA_PORT=27000
    export IOT_TDENGINE_IT_PORT=16041
    BOOTSTRAP_DATABASE=aura_boot_bootstrap_contract ARTIFACTS=${quoted(root)}
    environment_invalid() { echo \"$1\" >&2; exit 2; }
    resource_arguments=${quoted(argv.join('\n'))}
    ${parser}
    ${run}
    run_backend_gradle aura_boot --continue cleanTest test
    run_backend_gradle aura_boot --continue bootstrapBillingAccountTest
  `],{cwd:root,encoding:'utf8',env:{PATH:process.env.PATH}});
  for(const invalid of [argv.slice(0,-1),[...argv,'-Pforeign=1']]) {
    const rejected=spawnSync('bash',['-c',`set -uo pipefail
      environment_invalid() { echo "$1" >&2; exit 2; }
      resource_arguments=${quoted(invalid.join('\n'))}
      ${parser}
      echo forbidden-gradle-start
    `],{encoding:'utf8',env:{PATH:process.env.PATH}});
    assert.equal(rejected.status,2,'incomplete or extra arguments must stop before Gradle');
    assert.doesNotMatch(rejected.stdout,/forbidden-gradle-start/);
  }
  assert.equal(result.status,23,result.stderr);
  const invocations=result.stdout.trim().split('\n').map(line=>JSON.parse(line));assert.equal(invocations.length,2);
  for(const row of invocations) {
    assert.deepEqual(row.tsdb, ['', 'true', 'true'], 'CI must use isolated TDengine containers for both suites');
    assert.equal(row.database,'aura_boot');assert.equal(row.redis,'0');assert.equal(row.springRedis,'0');
    assert.equal(row.storage,path.join(root,'test-runtime/aura_boot/files'));
    assert.equal(row.evidence,path.join(root,'test-runtime/aura_boot/evidence'));
    for(const directory of [row.storage,row.evidence])assert.equal(statSync(directory).mode&0o777,0o700);
  }
  const rows=invocations.map(row=>row.args);
  for(const row of rows){assert.deepEqual(row.slice(3,3+argv.length),argv);assert.deepEqual(row.slice(0,3),['--no-daemon','-p','platform']);}
  assert.ok(argv.includes('-PauraAppTestForkEvery=64'),'the admitted worker lifetime must reach every original Gradle invocation');
  assert.deepEqual(rows[0].slice(3+argv.length),['--continue','cleanTest','test']);
  assert.deepEqual(rows[1].slice(3+argv.length),['--continue','bootstrapBillingAccountTest']);
  assert.doesNotMatch(rows.flat().join('\n'),/--tests|exclude|retry|ContextCache/);
});


test('backend CI preserves JUnit evidence from every extracted module', t => {
  const directory=mkdtempSync(path.join(tmpdir(),'module-junit-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  for(const module of ['platform','platform/platform-agent','platform/platform-app']) {
    const output=path.join(directory,module,'build/test-results/test');mkdirSync(output,{recursive:true});
    writeFileSync(path.join(output,'TEST-owned.xml'),module);
  }
  const bootstrap=path.join(directory,'platform/build/test-results/bootstrapBillingAccountTest');mkdirSync(bootstrap,{recursive:true});
  writeFileSync(path.join(bootstrap,'TEST-bootstrap.xml'),'bootstrap');
  const body=source.slice(source.indexOf('for build in "$PROJECT_ROOT/platform/build"'),source.lastIndexOf('exit "$gradle_status"'));
  assert.ok(body.includes('test-results/$task'));
  const artifacts=path.join(directory,'evidence');mkdirSync(path.join(artifacts,'junit'),{recursive:true});
  const run=spawnSync('bash',['-c',body],{encoding:'utf8',env:{...process.env,PROJECT_ROOT:directory,ARTIFACTS:artifacts}});
  assert.equal(run.status,0,run.stderr);
  for(const module of ['platform','platform-agent','platform-app'])assert.equal(readFileSync(path.join(artifacts,'junit',module,'test/TEST-owned.xml'),'utf8'),module==='platform'?'platform':'platform/'+module);
  assert.equal(readFileSync(path.join(artifacts,'junit/platform/bootstrapBillingAccountTest/TEST-bootstrap.xml'),'utf8'),'bootstrap');
  const build=readFileSync(gradleBuild,'utf8');
  assert.match(build,/project\(':platform-app'\)\.sourceSets\.test\.output/);
  assert.match(build,/project\(':platform-app'\)\.sourceSets\.test\.runtimeClasspath/);
});
