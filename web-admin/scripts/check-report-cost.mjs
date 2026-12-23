// Run against two successful Playwright replays on the same isolated database and edition.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const groups = ['entry-1', 'entry-10', 'entry-100', 'agent-1', 'agent-10', 'agent-50'];
function read(file) {
  const rows = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(rows.length, 180, 'Expected six groups of 30 measured requests');
  return groups.map((name) => {
    const samples = rows.filter((s) => s.name === name);
    assert.equal(samples.length, 30, name);
    const column = (key) => samples.map((s) => s[key]).sort((a, b) => a - b);
    const median = (key) => (column(key)[14] + column(key)[15]) / 2;
    for (const s of samples) {
      assert(Number.isFinite(s.ms) && s.ms > 0, name);
      for (const k of ['read', 'auth', 'repeat', 'write'])
        assert(Number.isSafeInteger(s[k]) && s[k] >= 0, name);
      assert(s.read > 0 && s.auth <= s.read && s.repeat < s.read, name);
      assert.equal(
        s.sql.reduce((n, q) => n + q.calls, 0),
        s.read + s.write,
        name,
      );
      if (name.startsWith('entry-')) {
        const n = Number(name.split('-')[1]);
        assert(
          s.write >= 2 * n && s.sql.some((q) => q.table === 'ab_data_change_log' && q.calls >= n),
          name + ' missing audit',
        );
      } else {
        assert(
          s.sql.some((q) => q.table === 'ab_im_message'),
          name + ' missing message reads',
        );
      }
    }
    return {
      name,
      read: median('read'),
      auth: median('auth'),
      write: median('write'),
      repeat: median('repeat'),
      p95: Math.round(column('ms')[28] * 100) / 100,
    };
  });
}
const before = read(process.argv[2]);
const after = read(process.argv[3]);
console.table(before);
console.table(after);
for (const i of [2, 5]) {
  const a = before[i],
    b = after[i];
  assert(a.repeat > 0 && b.repeat * 2 <= a.repeat, a.name + ' repeated reads');
  assert(b.p95 <= a.p95, a.name + ' p95');
}
