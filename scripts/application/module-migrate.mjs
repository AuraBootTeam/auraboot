import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHistories, inventory, lockedModules, moduleOrder } from './module-history.mjs';

const [rootArg, action = 'migrate', extra] = process.argv.slice(2);
if (!rootArg || !['plan','migrate'].includes(action)) throw Error('Expected artifact directory and plan|migrate');
const root = resolve(rootArg);
const lockPath = join(root,'application.lock');
execFileSync(process.execPath, [fileURLToPath(new URL('application-artifact-verifier.mjs', import.meta.url)),
  '--lock',lockPath,'--artifact-root',root], {stdio:'inherit'});
const lock = JSON.parse(readFileSync(lockPath,'utf8'));
const {PGHOST:host,PGPORT:port,PGUSER:user,PGPASSWORD:password,PGDATABASE:database} = process.env;
if (!/^[a-zA-Z0-9_.-]+$/.test(host ?? '') || !/^[0-9]+$/.test(port ?? '') ||
    !/^[a-zA-Z0-9_-]+$/.test(database ?? '') || !user) throw Error('Explicit PostgreSQL settings required');
let modules;
if (extra) {
  // Before the product exists, only its isolated build DB may use checkout SQL.
  if (!/^aura_bpm_/.test(database) && database !== 'aura_product_build_ci') throw Error('Expected isolated build database');
  const id = extra.split('/').at(-1);
  modules = moduleOrder(['core',id]).map(m => ({...m,path:m.id === 'core' ? 'migrations/core' : resolve(extra)}));
} else {
  modules = lockedModules(lock);
}
for (const m of modules) {
  m.directory = resolve(root,m.path);
  m.files = inventory(m.directory);
}
const args = ['-X','-qAt','-v','ON_ERROR_STOP=1'];
const query = sql => execFileSync('psql',[...args,'-c',sql],{encoding:'utf8'}).trim();
const exists = table => query("SELECT to_regclass('public." + table + "') IS NOT NULL") === 't';
function history(table) {
  return JSON.parse(query('SELECT coalesce(json_agg(t ORDER BY installed_rank), \'[]\') FROM public."' + table +
    '" t'));
}

function flyway(m, operation) {
  const flags = ['-locations=filesystem:' + m.directory, '-table=' + m.table,
    '-schemas=public','-defaultSchema=public','-baselineOnMigrate=false','-outOfOrder=false',
    '-validateMigrationNaming=true','-validateOnMigrate=true','-cleanDisabled=true','-failOnMissingLocations=true'];
  // V20261123203000 checks the old history for an earlier recovery script.
  // On new databases expose the real Core history only to this Flyway session.
  if (m.compatibilityView && operation === 'migrate')
    flags.push('-initSql=CREATE TEMP VIEW ab_flyway_schema_history AS SELECT * FROM public.ab_core_flyway_history OFFSET 0');
  if (operation === 'baseline') flags.push('-baselineVersion=' + m.baseline);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FLYWAY_')));
  execFileSync('flyway',[...flags,operation],{stdio:'inherit',cwd:root,env:{...env,
    FLYWAY_URL:'jdbc:postgresql://' + host + ':' + port + '/' + database,
    FLYWAY_USER:user,FLYWAY_PASSWORD:password ?? ''}});
}

function run() {
  const legacyTable = 'ab_flyway_schema_history';
  const hasLegacy = exists(legacyTable);
  const legacy = hasLegacy ? history(legacyTable) : [];
  modules[0].compatibilityView = !hasLegacy;
  for (const m of modules) {
    m.exists = exists(m.table);
    m.rows = m.exists ? history(m.table) : [];
  }
  if (!legacy.length && !modules[0].exists &&
      query("SELECT count(*) FROM pg_tables WHERE schemaname='public'") !== '0')
    throw Error('Refusing to baseline an unrecognized nonempty schema');
  checkHistories(modules,legacy);
  for (const m of modules) console.log(JSON.stringify({module:m.id,table:m.table,baseline:m.baseline,
    applied:m.applied,pending:m.files.length-m.applied}));
  if (action === 'plan') return;
  if (legacy.length && modules.some(m => !m.exists && m.prefix)) {
    const parent = process.env.AURA_MIGRATION_BACKUP_DIR;
    if (!parent) throw Error('Set AURA_MIGRATION_BACKUP_DIR to an existing backup directory');
    const backup = join(mkdtempSync(join(resolve(parent),database+'-')),'before.dump');
    execFileSync('pg_dump',['--format=custom','--file',backup,database],{stdio:'inherit'});
    execFileSync('pg_restore',['--list',backup],{stdio:'ignore'});
    console.log('Verified backup archive: ' + backup);
  }
  for (const m of modules) {
    if (!m.exists) flyway(m,'baseline');
    flyway(m,'migrate');
    flyway(m,'validate');
    m.rows = history(m.table);
    m.exists = true;
    checkHistories(modules,legacy);
    if (m.applied !== m.files.length) throw Error('Incomplete module: ' + m.id);
  }
}

// Hold one database session for the whole plan, including backup and all modules.
const guard = spawn('psql',args,{stdio:['pipe','pipe','inherit']});
const done = once(guard,'close');
try {
  guard.stdin.write("SELECT pg_try_advisory_lock(hashtext('auraboot.module-migrate'));\n");
  const acquired = await Promise.race([once(guard.stdout,'data').then(([v]) => v.toString().trim()),done.then(()=>null)]);
  if (acquired !== 't') throw Error('Cannot acquire module migration lock');
  run();
} finally {
  guard.stdin.end();
  await done;
}
