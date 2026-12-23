// Check the actual Playwright results, including cases silently omitted by a fixture switch or grep.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const journeys = ['A03 Block', 'A03 CellGrid'];
const required = new Map([
  [
    'chromium',
    [
      ...journeys,
      'A03 preserve',
      'A02 Block',
      'A02 CellGrid',
      'A06 Block',
      'A06 CellGrid',
      'R12 compare',
      'PG06',
      'DA01',
      'GC08',
      'PG02',
      'PG03',
      'PG05',
      'PG07',
    ],
  ],
  ['firefox', journeys],
  ['webkit', journeys],
]);
const access = process.argv[3] === '--access';
if (process.argv[3] === '--complex') {
  for (const name of required.keys()) {
    required.set(name, ['P1 C05 generated chart', 'P1 C05 cross expansion,', 'P1 C05 natural inbox']);
  }
} else if (access) {
  for (const name of required.keys()) {
    required.set(
      name,
      ['withdraw', 'folder', 'model'].map((cause) => 'C03 three reader surfaces ' + cause),
    );
  }
}
const pending = new Set(
  [...required].flatMap(([browser, names]) => names.map((name) => browser + ' ' + name)),
);
const count = pending.size;
function inspect(suite) {
  for (const spec of suite.specs ?? [])
    for (const test of spec.tests) {
      const key = [...pending].find((value) =>
        (test.projectName + ' ' + spec.title + ' ').startsWith(value + ' '),
      );
      assert(key, 'Unexpected or duplicate case ' + test.projectName + ' ' + spec.title);
      assert.equal(test.expectedStatus, 'passed', key);
      assert.equal(test.status, 'expected', key);
      assert.deepEqual(
        test.results.map((r) => r.status),
        ['passed'],
        key,
      );
      if (spec.title.startsWith('A03 preserve ')) {
        const seals = test.annotations.filter((a) => a.type === 'seal').map((a) => a.description);
        assert.equal(seals.length, 20);
        assert.equal(new Set(seals.map((s) => s.split(' ')[1])).size, 20);
        for (const status of ['200', '202']) {
          assert.equal(seals.filter((s) => s.startsWith(status + ' ')).length, 10);
        }
      }
      if (access) {
        const checks = test.annotations.filter((a) => a.type === 'revoke-ms');
        assert.equal(checks.length, 10, key);
        assert(
          checks.every((a) => /^\d{1,4}$/.test(a.description)),
          key,
        );
      }
      pending.delete(key);
    }
  for (const child of suite.suites ?? []) inspect(child);
}
inspect(report);
assert.equal(pending.size, 0, 'Missing report output cases ' + [...pending].join(', '));
assert.equal(report.stats.expected, count);
console.log('Report output checks passed across three browsers (' + count + ' cases)');
