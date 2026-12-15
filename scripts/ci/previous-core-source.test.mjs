import test from 'node:test';
import assert from 'node:assert/strict';
import { previousCoreSource } from './previous-core-source.mjs';

const archive = '/frozen/previous.tar';
const row = { file: archive, sha256: '1cfe26926bb72114fc9f3939a5bb7faa074f19850fd3ae17b7718a4cf7662d66' };
test('Core 1.1 binds the RC14 producer, not the publication tag', () => {
  assert.equal(previousCoreSource('1.1.0', archive, {files:[row]}), '4ae67dc136e4e7092b0b95c90e0d99c9cad5c24a');
  assert.equal(previousCoreSource('1.0.0', archive, {files:[row]}), '640057f2a3ee08c7cc581202781a3be49bb409ae');
});
test('missing, ambiguous, unreviewed and unrelated baselines fail closed', () => {
  for (const files of [[], [row,row], [{...row,file:'/wrong'}], [{...row,sha256:'f'.repeat(64)}]]) {
    assert.throws(() => previousCoreSource('1.1.0', archive, {files}));
  }
  assert.throws(() => previousCoreSource('1.2.0', archive, {files:[row]}));
});
