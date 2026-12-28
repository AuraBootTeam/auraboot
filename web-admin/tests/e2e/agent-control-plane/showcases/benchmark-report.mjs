// Usage: node benchmark-report.mjs <comparison-output> <first-0> ... <first-9>
// The input files contain private traces. Emit only summed usage and non-identifying metrics.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const [comparison, ...first] = process.argv.slice(2);
const bytes = readFileSync(new URL('./business-benchmark.json', import.meta.url));
const cases = JSON.parse(bytes);
assert.equal(first.length, cases.length);
const read = (dir, file) => JSON.parse(readFileSync(join(dir, file + '.json'), 'utf8'));
const timing = read(comparison, 'summary');
const result = { sha256: createHash('sha256').update(bytes).digest('hex'), runs: [] };
for (const run of ['first', 'pro', 'flash']) {
  const times = [],
    endToEnd = [],
    errors = [];
  let input = 0,
    output = 0,
    calls = 0,
    cells = 0;
  const model = 'deepseek-v4-' + (run === 'pro' ? 'pro' : 'flash');
  for (const [index, spec] of cases.entries()) {
    const dir = run === 'first' ? first[index] : comparison;
    const id = run === 'first' ? 'benchmark-' + index : run + '-3-' + index;
    try {
      const { usage, message, scope, facts } = read(dir, id);
      assert.ok(usage.length > 0 && usage.every((u) => u.model === model));
      calls += usage.length;
      for (const call of usage) {
        input += call.input;
        output += call.output;
      }
      const { rows } = read(dir, id + '-oracle');
      const expected = rows.map(({ label, ...r }) => ({
        group: label,
        values: Object.values(r).map((x) => String(x ?? '—')),
      }));
      assert.equal(message, spec[4]);
      assert.equal(rows.length, 3);
      assert.ok(rows.every((row) => row.label.startsWith(scope.keyword)));
      assert.deepEqual(facts.find((x) => x.outcome === 'aggregate_result')?.rows, expected);
      if (run !== 'first') {
        const entry = timing.find((t) => t.id === id && t.passed);
        assert.ok(entry);
        endToEnd.push(entry.elapsed);
        assert.equal(read(first[index], 'benchmark-' + index).scope.keyword, scope.keyword);
      } else assert.ok(read(dir, 'passed').includes('benchmark'));
      times.push(usage.reduce((n, item) => n + item.ms, 0));
      cells += expected.reduce((n, item) => n + item.values.length, 0);
    } catch {
      errors.push(index);
    }
  }
  function summarize(values) {
    if (!values.length) return null;
    const sorted = values.toSorted((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return {
      median: (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      max: sorted.at(-1),
    };
  }
  result.runs.push({
    run,
    model,
    concurrency: run === 'first' ? 1 : 3,
    passed: times.length,
    total: cases.length,
    errors,
    cells,
    calls,
    input,
    output,
    modelMs: summarize(times),
    pageAndVerificationMs: summarize(endToEnd),
  });
}
console.log(JSON.stringify(result, null, 2));
if (result.runs.some((r) => r.errors.length)) process.exitCode = 1;
