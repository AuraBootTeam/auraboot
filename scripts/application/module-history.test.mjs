import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNoMigrationCollisions } from './application-contract.mjs';
import { checkHistories, inventory, lockedModules, moduleOrder, versionKey } from './module-history.mjs';

const file = (version, name) => ({version, script:'V'+version+'__'+name+'.sql', checksum:42});
const sql = f => ({...f, success:true, type:'SQL'});
const base = version => ({type:'BASELINE', version, success:true});
const modules = () => moduleOrder(['core','bpm']).map(m => ({
  ...m, files:['1','2'].map(v => file(v,m.id)), rows:[], exists:false,
}));

test('per-module only permits version reuse across distinct owners', t => {
  const artifactRoot = mkdtempSync(join(tmpdir(),'module-history-'));
  t.after(() => rmSync(artifactRoot,{recursive:true}));
  const artifacts = ['core','bpm'].map(id => {
    mkdirSync(join(artifactRoot,id));
    writeFileSync(join(artifactRoot,id,'V1__'+id+'.sql'), id === 'core' ? '\ufeff1234\r\n56789' : '123456789');
    assert.equal(inventory(join(artifactRoot,id))[0].checksum, -873187034);
    return {type:'migration',id,localPath:id};
  });
  assert.throws(() => assertNoMigrationCollisions(artifacts,{artifactRoot}),/collision/);
  const options = {artifactRoot,migrationMode:'per-module'};
  assertNoMigrationCollisions(artifacts,options);
  writeFileSync(join(artifactRoot,'bpm','V01_0__other.sql'),'');
  assert.throws(() => inventory(join(artifactRoot,'bpm')),/duplicate/);
  assert.throws(() => assertNoMigrationCollisions(artifacts,options),/collision/);
  assert.equal(versionKey('01_0002.0'),'1.2');
});

test('lock order, module identifiers and canonical paths are enforced', () => {
  const nodes = ['core','bpm','hr-pay'].map(id => ({id,kind:'migration'}));
  const artifacts = nodes.map(({id}) => ({id,type:'migration',localPath:'migrations/'+id})).reverse();
  const lock = {migrationMode:'per-module',composition:{nodes},artifacts};
  assert.equal(lockedModules(lock)[2].table,'ab_hr_pay_flyway_history');
  artifacts[0].localPath = '../other';
  assert.throws(() => lockedModules(lock), /path/);
  for (const ids of [['bpm','core'],['core','core'],['core','x_y'],['core','../']])
    assert.throws(() => moduleOrder(ids));
});

test('interleaved legacy versions keep independent prefixes and resume after baseline', () => {
  const ms = modules();
  const [c,b] = ms;
  const legacy = [sql(c.files[0]), ...b.files.map(sql)];
  checkHistories(ms,legacy);
  assert.deepEqual(ms.map(m => m.baseline),['1','2']);
  c.exists = true;
  c.rows = [base('1')];
  checkHistories(ms,legacy);
  assert.equal(c.applied,1);
  c.rows.push(sql(c.files[1]));
  b.exists = true;
  b.rows = [base('2')];
  checkHistories(ms,legacy);
  assert.deepEqual(ms.map(m => m.applied),[2,2]);
  c.rows[1].checksum++;
  assert.throws(() => checkHistories(ms,legacy),/checksum/);
});

test('reject untrusted history before writes', () => {
  const ms = modules();
  const [c,b] = ms;
  const row = sql(c.files[0]);
  for (const r of [{...row,success:false},{...row,checksum:0},sql(c.files[1]),sql(file('3','other'))])
    assert.throws(() => checkHistories(ms,[r]));
  b.exists = true;
  assert.throws(() => checkHistories(ms,[]),/predecessor/);
  c.exists = true;
  assert.throws(() => checkHistories(ms,[row]),/baseline/);
  c.rows = [base('2')];
  assert.throws(() => checkHistories(ms,[row]),/baseline/);
  b.files[0] = c.files[0];
  assert.throws(() => checkHistories(ms,[row]),/ambiguous/);
});
