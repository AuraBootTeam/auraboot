import { inventory, verify } from './check-report-journeys.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const expected = {
  edition: 'oss',
  commit: 'a'.repeat(40),
  build: 'b'.repeat(64),
  run: 'campaign123',
};
const sample = () =>
  inventory.map((titles) => ({
    stats: { expected: titles.length, skipped: 0, unexpected: 0, flaky: 0 },
    errors: [],
    suites: [
      {
        specs: titles.map((title) => ({
          title,
          id: title,
          file: 'e2e/designer/report-dataset.spec.ts',
          ok: true,
          tests: [
            {
              projectName: 'chromium',
              expectedStatus: 'passed',
              annotations: [{ type: 'report-run', description: JSON.stringify(expected) }],
              status: 'expected',
              results: [{ status: 'passed', retry: 0, errors: [] }],
            },
          ],
        })),
      },
    ],
  }));
test('requires both exact suites', () => assert.equal(verify(sample(), expected).passed, 29));
for (const key of Object.keys(expected))
  test('rejects mismatched ' + key, () => {
    const reports = sample();
    reports[1].suites[0].specs[0].tests[0].annotations[0].description = JSON.stringify({
      ...expected,
      [key]: 'another',
    });
    assert.throws(() => verify(reports, expected));
  });
for (const [name, mutate] of Object.entries({
  omitted: (s, r) => {
    s.shift();
    r.stats.expected--;
  },
  duplicate: (s) => (s[1] = s[0]),
  renamed: (s) => (s[0].title += ' substitute'),
  retries: (s) => (s[0].tests[0].results[0].retry = 1),
  unbound: (s) => (s[0].tests[0].annotations = []),
  skipped: (s, r) => r.stats.skipped++,
  swap: (s) => (s[0].title = inventory[1][0]),
  failed: (s) => (s[0].tests[0].results[0].status = 'failed'),
}))
  test('rejects ' + name, () => {
    const r = sample();
    mutate(r[0].suites[0].specs, r[0]);
    assert.throws(() => verify(r, expected));
  });
