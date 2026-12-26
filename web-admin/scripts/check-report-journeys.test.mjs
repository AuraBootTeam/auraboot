import { inventory, e08Inventory, f123Inventory, verify } from './check-report-journeys.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const expected = {
  edition: 'oss',
  commit: 'a'.repeat(40),
  build: 'b'.repeat(64),
  run: 'campaign123',
};
const sample = (required = inventory) =>
  required.map((titles) => ({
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

function extended() {
  const reports = sample(e08Inventory);
  for (const [name, prefix] of Object.entries({
    trace: 'D07 D08',
    upgrade: 'D12 detect',
    retry: 'P1 C05 natural',
    remap: 'D14',
    draft: 'E02',
    conversion: 'E03',
    find: 'E05',
    query: 'E05',
    download: 'E05',
  })) {
    reports[0].suites[0].specs
      .find((s) => s.title.startsWith(prefix))
      .tests[0].annotations.push({
        type: 'report-ux',
        description: JSON.stringify({ name, ms: 100, pointer: 1, edit: 0 }),
      });
  }
  const tiers = reports[1].suites[0].specs[0].tests[0].annotations;
  for (const name of ['preview', 'catalog', 'stewards', 'xlsx'])
    for (const concurrency of [1, 2, 4]) {
      tiers.push({
        type: 'report-cost',
        description: JSON.stringify({
          name,
          concurrency,
          samples: concurrency * (name === 'xlsx' ? 10 : 30),
          p50: 23,
          p95: 43,
          reads: 20,
          writes: 0,
          auth: 4,
        }),
      });
    }
  return { reports, tiers };
}
test('E08 requires the complete workload and browser evidence', () => {
  const result = verify(extended().reports, expected, true);
  assert.equal(result.load.length, 12);
  assert.equal(result.ux.length, 9);
  assert.equal(result.passed, 35);
  assert.throws(() => verify(sample(), expected, true));
});
for (const [key, change] of Object.entries({
  supplement: (_, r) => r.pop(),
  missingCounter: (_, r) => r[0].suites[0].specs.at(-1).tests[0].annotations.pop(),
  missing: (a) => a.pop(),
  duplicate: (a) => a.push(a[1]),
  short: (a) => (a[1].description = a[1].description.replace('"samples":30', '"samples":1')),
  budget: (a) => (a[1].description = a[1].description.replace('"p95":43', '"p95":3000')),
  misattributed: (a, r) =>
    r[0].suites[0].specs[0].tests[0].annotations.push(
      r[0].suites[0].specs.at(-1).tests[0].annotations.pop(),
    ),
}))
  test('E08 rejects ' + key, () => {
    const { reports, tiers } = extended();
    change(tiers, reports);
    assert.throws(() => verify(reports, expected, true));
  });

test('F123 requires 30 export batches, scoped cases and the latency budgets', () => {
  const { reports, tiers } = extended();
  reports[2] = sample(f123Inventory)[2];
  assert.throws(() => verify(reports, expected, 'f123'));
  for (const tier of tiers.filter((t) => t.type === 'report-cost')) {
    const value = JSON.parse(tier.description);
    tier.description = JSON.stringify({ ...value, samples: 30 * value.concurrency });
  }
  assert.equal(verify(reports, expected, 'f123').passed, 39);
  for (const name of ['xlsx', 'stewards']) {
    const tier = tiers.find(
      (t) =>
        t.type === 'report-cost' &&
        JSON.parse(t.description).name === name &&
        JSON.parse(t.description).concurrency === 4,
    );
    const current = tier.description;
    tier.description = JSON.stringify({
      ...JSON.parse(current),
      p95: name === 'xlsx' ? 5001 : 1001,
    });
    assert.throws(() => verify(reports, expected, 'f123'));
    tier.description = current;
  }
});
