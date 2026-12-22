import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sha256Path } from './application-contract.mjs';
import { webDirectory, webInputs } from './core-web-runtime.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'core-web-slot-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const state = join(root, 'state');
  mkdirSync(state);
  mkdirSync(join(root,'web'));
  const save = (name, data) => writeFileSync(join(root,name), JSON.stringify(data));
  function release(version, web='first', dependency='a') {
    const identity = 'sha256:' + version.repeat(64);
    const artifacts = [{type:'npm',id:'@auraboot/web-shell',version:'1',digest:'sha256:'+dependency.repeat(64)}];
    save('application.lock',{identity,artifacts});
    save('artifact-catalog.json',{artifacts});
    writeFileSync(join(root,'web/index.js'),web);
    save('release-receipt.json',{lockIdentity:identity,web:{digest:sha256Path(join(root,'web'))}});
    return webInputs(root,true);
  }
  function install(inputs) {
    const path = webDirectory(state,inputs,true,()=>4*1024**3);
    cpSync(join(root,'web'),join(path,'web-admin/build'),{recursive:true});
    writeFileSync(join(path,'.ready'),inputs.key);
    return path;
  }
  return {root,state,release,install};
}

test('backend changes reuse the same Web bytes even when the disk budget is exhausted', t=>{
  const {state,release,install}=fixture(t);
  const first=install(release('a'));
  const next=release('b');
  assert.equal(webDirectory(state,next,true,()=>0),first);
  assert.equal(webDirectory(state,next,false),first);
  const second=install(release('c','new'));
  assert.notEqual(second,first);
  assert.throws(()=>webDirectory(state,release('d','new','b'),true),/Two Core/);
  writeFileSync(join(first,'web-admin/build/index.js'),'modified');
  assert.throws(()=>webDirectory(state,next,true),/bytes changed/);
});

test('legacy exact installs remain stoppable and redirected directories fail closed', t=>{
  const {root,state,release}=fixture(t);
  const inputs=release('a');
  assert.throws(()=>webDirectory(state,inputs,true,()=>0),/GiB/);
  const legacy=join(state,'web-'+inputs.lock);
  mkdirSync(legacy);
  writeFileSync(join(legacy,'.ready'),'');
  assert.equal(webDirectory(state,inputs,false),legacy);
  symlinkSync(root,join(state,'web-a'));
  assert.throws(()=>webDirectory(state,release('b'),true),/Invalid Core Web directory/);
  writeFileSync(join(root,'artifact-catalog.json'),'{"artifacts":[]}');
  assert.throws(()=>webInputs(root,true),/catalog/);
});

test('ready markers must be regular files opened without following links', t=>{
  const {root,state,release}=fixture(t);
  const inputs=release('a');
  mkdirSync(join(state,'web-a'));
  symlinkSync(join(root,'application.lock'),join(state,'web-a','.ready'));
  assert.throws(()=>webDirectory(state,inputs,true), {code:'ELOOP'});
});
