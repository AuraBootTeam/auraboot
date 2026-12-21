import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { crc32 } from 'node:zlib';

// The lock graph is a linear dependency order: every predecessor must succeed.
export function moduleOrder(ids) {
  if (ids[0] !== 'core' || new Set(ids).size !== ids.length) throw Error('Expected core first and unique module IDs');
  return ids.map(id => {
    if (!/^[a-z][a-z0-9-]{0,43}$/.test(id)) throw Error('Unsupported migration owner: ' + id);
    return { id, table: 'ab_' + id.replaceAll('-', '_') + '_flyway_history' };
  });
}

export function lockedModules(lock) {
  if (lock.migrationMode !== 'per-module') throw Error('Expected per-module migration lock');
  const nodes = lock.composition.nodes.filter(n => n.kind === 'migration');
  const artifacts = lock.artifacts.filter(a => a.type === 'migration');
  if (nodes.length !== artifacts.length) throw Error('Migration graph mismatch');
  return moduleOrder(nodes.map(n => n.id)).map(module => {
    const artifact = artifacts.find(a => a.id === module.id);
    if (artifact?.localPath !== 'migrations/' + module.id) throw Error('Invalid migration path for ' + module.id);
    return { ...module, path: artifact.localPath };
  });
}

export function versionKey(version) {
  if (!/^\d+(?:[._]\d+)*$/.test(version)) throw Error('Invalid migration version: ' + version);
  const parts = version.split(/[._]/).map(BigInt);
  while (parts.length > 1 && parts.at(-1) === 0n) parts.pop();
  return parts.join('.');
}

function compare(a,b) {
  const x = a.version.split('.'), y = b.version.split('.');
  for (let i=0; i<Math.max(x.length,y.length); i++) {
    const delta = BigInt(x[i] ?? 0) - BigInt(y[i] ?? 0);
    if (delta) return delta < 0n ? -1 : 1;
  }
  return 0;
}

export function inventory(directory) {
  const seen = new Set();
  const files = readdirSync(directory, { withFileTypes: true }).map(entry => {
    const script = entry.name;
    const match = /^V(\d+(?:[._]\d+)*)__.+\.sql$/.exec(script);
    if (!entry.isFile() || !match) throw Error('Expected flat versioned SQL: ' + script);
    const version = versionKey(match[1]);
    if (version === '0' || seen.has(version)) throw Error('Invalid or duplicate version: ' + script);
    seen.add(version);
    const sql = readFileSync(resolve(directory, script), 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]/g, '');
    return { version, script, checksum: crc32(sql) | 0 };
  });
  if (!files.length) throw Error('No migrations: ' + directory);
  return files.sort(compare);
}

// Compare exact script identities. A version alone cannot identify a legacy owner.
export function checkHistories(modules, legacy) {
  const owners = new Map();
  for (const m of modules) {
    m.prefix = 0;
    for (const file of m.files) {
      if (owners.has(file.script)) owners.set(file.script, null);
      else owners.set(file.script, m);
    }
  }
  function check(row,file) {
    if (!file || !row.success || row.type !== 'SQL' || versionKey(row.version) !== file.version ||
        row.script !== file.script || row.checksum !== file.checksum)
      throw Error('History gap, failure or checksum mismatch at ' + row.script);
  }
  for (const row of legacy) {
    const owner = owners.get(row.script);
    if (!owner) throw Error('Unknown or ambiguous legacy script: ' + row.script);
    check(row,owner.files[owner.prefix++]);
  }
  let incomplete = false;
  for (const m of modules) {
    const rows = m.rows.slice();
    const baseline = rows[0]?.type === 'BASELINE' ? rows.shift() : null;
    const expected = m.prefix ? m.files[m.prefix-1].version : '0';
    if (baseline && (!baseline.success || versionKey(baseline.version) !== expected) ||
        !baseline && m.prefix && m.exists)
      throw Error('Unverified baseline: ' + m.id);
    if (incomplete && m.exists) {
      // An existing successor can coexist with newly published predecessor scripts.
      // A missing predecessor history, however, cannot be skipped.
      throw Error('Missing predecessor history for ' + m.id);
    }
    if (!m.exists) incomplete = true;
    rows.forEach((row,index) => check(row,m.files[m.prefix+index]));
    m.baseline = expected;
    m.applied = m.prefix + rows.length;
  }
  return modules;
}
