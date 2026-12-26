// Input: one Playwright JSON run for the functional journeys, one isolated D13 replay.
// No traces, user identifiers, database queries or human timing estimates enter the summary.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const tasks = [
  ['找到当月报表', 30, ['E05 calendar', 'D01 D02 block', 'D01 D02 cellGrid']],
  [
    '查询上月明细并下载',
    60,
    ['E05 calendar', 'D01 D02 block', 'D01 D02 cellGrid', 'D05 D06 quick block'],
  ],
  ['问数并独立核对', 120, ['D07 D08', 'D14 D11']],
  ['从零制作部门汇总', 300, ['R5 model pivot', 'D05 D06 quick grid']],
  ['从 Excel 制作复杂样例', 1200, ['AI03 map', 'D11 batch']],
  [
    '核对转换后的金额和排序并确认差异',
    null,
    ['R5 model pivot', 'P1 B03 block', 'P1 B03 cellGrid', 'D14 D11'],
  ],
  ['向指定部门发布', 120, ['D05 D06 quick grid']],
  [
    '手机完成填报',
    180,
    [
      'P1 C08 cellGrid Chinese',
      'P1 C08 block Chinese',
      'P1 C08 cellGrid English',
      'P1 C08 block English',
      'D10 monthly',
    ],
  ],
  ['从异常进入明细', null, ['D07 D08', 'D09 drill']],
  ['找到失败订阅并恢复', 180, ['P1 C05 natural']],
  [
    '验证撤权后各入口不可读',
    null,
    [
      'R4 analysis center isolates',
      'R5 shared dataset',
      'D09 drill',
      'D12 transfer',
      'D12 detect',
      'D13 compare',
    ],
  ],
  [
    '返回后保留原筛选并按新权限查询',
    null,
    ['D01 D02 block', 'D01 D02 cellGrid', 'R4 analysis center isolates'],
  ],
];
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const inventory = [
  [
    'FE07 dispatch an annual budget, remind, roll up departments and seal posted amounts',
    'D10 monthly organization dispatch through archive',
    'AI03 map a merged header and compare real budgets in both editors',
    'R4 analysis center opens resources, favorites, operations and jobs from home',
    'R4 analysis center isolates readers and drops a revoked favorite and direct link',
    'R5 model pivot reconciles D04 ranked tuples, drill, formulas, private plans, live dashboard and both report layouts',
    'R5 shared dataset pins the revision and refuses a reader deep link, D03 private exploration and withdrawal',
    'P1 B03 block compare, recheck and undo measure repairs',
    'P1 B03 cellGrid compare, recheck and undo measure repairs',
    'P1 B03 only repairs the zero instance in an expanded formula',
    'P1 C05 natural inbox delivery and retry from the same sealed snapshot',
    'P1 C08 cellGrid Chinese dictionary import, correct, post and reload',
    'P1 C08 cellGrid English dictionary import, correct, post and reload',
    'P1 C08 block Chinese dictionary import, correct, post and reload',
    'P1 C08 block English dictionary import, correct, post and reload',
    'D01 D02 block from catalog to results, export and return',
    'D01 D02 cellGrid from catalog to results, export and return',
    'D05 D06 quick block from orders to scoped publication, simulation, export and withdrawal',
    'D05 D06 quick grid from orders to scoped publication, simulation, export and withdrawal',
    'D07 D08 certified business data, follow-ups and outlier evidence stay scoped to the live release',
    'D09 drill, confirm once, replay and resolve a personal task',
    'D12 transfer without grants and reject a stale decision',
    'D14 D11 reconcile six templates after switching releases and undo a trial',
    'D11 batch field and expanded formula edits share one reversible history entry',
    'D12 detect idle reports and shared version drift without rebinding',
    'E02 scoped private report draft, review, return and release',
    'E03 conversion snapshot recheck, refusal and cancellation',
    'E05 calendar lookup, mobile amounts and scoped file',
  ],
  ['D13 compare serial and concurrent model preview under current grants'],
];
export const e08Inventory = [
  ...inventory,
  [
    'R06 manager reconciles authorized records and self scope excludes another owner',
    'R06 identical report codes in distinct tenants do not share definitions or data',
    'IA02 reader scope applies to choices, totals, detail, ownership and revoked runs',
    'PO02 inherited audience and operation limits revoke old files and hide history across readers',
    'P1 C05 generated chart capacities and published detail fallbacks',
    'P1 C05 cross expansion, nested orders, consecutive releases and historical print',
  ],
];
export const f123Inventory = [
  ...inventory,
  [
    ...e08Inventory[2].filter((title) => !title.startsWith('R06 identical')),
    'RT01 RT02 RT03 RT04 sealed run, frozen async files and subscription inbox',
    'RT05 running cancellation, stale fences, retention and metadata invalidation',
    'PO08 manage a live export queue with partial cancellation, retry, audit and permission checks',
    'F02 Block private draft return resubmit and publish',
    'F03 concurrent export replay returns one job and one verified file',
  ],
];
export const f08Inventory = [
  [
    'F05 replays joined, cleaned and grouped orders in the selected month and region',
    'D14 D11 reconcile six templates after switching releases and undo a trial',
    'D12 detect idle reports and shared version drift without rebinding',
    'F05 processed anomaly, personal follow-up and withdrawal',
    'F06 representative cases invalidate on result, revision or publication changes',
    'F06 external timeout, duplicate acknowledgment, refusal, throttling and manual redelivery',
    'F07 full controls for weighted and closing balances and workbook migration',
    'F04 fiscal period and mobile amount block',
    'F04 fiscal period and mobile amount cellGrid',
  ],
  [
    'WB01 import XLSX, rebind across sheets and print a sealed two-format report',
    'WB03 reject unsupported Excel formulas without altering the draft',
    'A03 Block compose and repeat a three-level Block header in sealed PDF and Excel',
    'A03 CellGrid reconcile a signed balance sheet across preview, PDF and Excel print areas',
  ],
  inventory[1],
];
export const liveInventory = [
  [
    'P1 B01 shared recipe through Agent D04 ranked review, pivot, two layouts, two restricted readers and withdrawal',
  ],
];
const segments = new Map([
  ['trace', 'D07 D08'],
  ['upgrade', 'D12 detect'],
  ['retry', 'P1 C05 natural'],
  ['remap', 'D14 D11'],
  ['draft', 'E02 scoped'],
  ['conversion', 'E03 conversion'],
  ['find', 'E05 calendar'],
  ['query', 'E05 calendar'],
  ['download', 'E05 calendar'],
]);
const tiers = ['preview', 'catalog', 'stewards', 'xlsx'];
export function verify(reports, expected, extended = false) {
  const ux = [],
    load = [];
  const { edition, commit, build, run } = expected;
  assert(
    ['oss', 'enterprise'].includes(edition) &&
      /^[a-f0-9]{40}$/.test(commit) &&
      /^[a-f0-9]{64}$/.test(build) &&
      /^[a-zA-Z0-9_-]{8,96}$/.test(run ?? ''),
    'Missing expected identity',
  );
  const f123 = extended === 'f123';
  const cycle = ['f08', 'f08-cost', 'live'].includes(extended);
  const required =
    extended === 'live'
      ? liveInventory
      : extended === 'f08-cost'
        ? [inventory[1]]
        : extended === 'f08'
          ? f08Inventory
          : f123
            ? f123Inventory
            : extended
              ? e08Inventory
              : inventory;
  assert.equal(reports.length, required.length);
  const titles = [];
  const seen = new Set();
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      assert.equal(
        spec.file,
        cycle && f08Inventory[1].includes(spec.title)
          ? 'e2e/designer/report-grid.spec.ts'
          : 'e2e/designer/report-dataset.spec.ts',
      );
      assert(spec.ok && spec.tests.length === 1, spec.title);
      const [test] = spec.tests;
      assert(
        test.projectName === 'chromium' &&
          test.status === 'expected' &&
          test.expectedStatus === 'passed' &&
          test.results.length === 1,
        spec.title,
      );
      const [r] = test.results;
      assert(r.status === 'passed' && r.retry === 0 && r.errors.length === 0, spec.title);
      const ids = test.annotations.filter((a) => a.type === 'report-run');
      assert.equal(ids.length, 1);
      assert.deepEqual(JSON.parse(ids[0].description), expected);
      assert(spec.id && !seen.has(spec.id), 'Missing or repeated case id');
      if (extended)
        for (const a of test.annotations) {
          if (a.type === 'report-ux') {
            const x = JSON.parse(a.description);
            assert(
              segments.has(x.name) &&
                spec.title.startsWith(segments.get(x.name)) &&
                !ux.some((u) => u.name === x.name),
              'Unexpected UX segment',
            );
            assert(
              Number.isFinite(x.ms) &&
                x.ms > 0 &&
                [x.pointer, x.edit].every((n) => Number.isInteger(n) && n >= 0) &&
                x.pointer + x.edit > 0,
              'Invalid browser counters',
            );
            ux.push({ name: x.name, ms: x.ms, pointer: x.pointer, edit: x.edit });
          }
          if (a.type === 'report-cost') {
            const { name, concurrency, samples, p50, p95, reads, writes, auth } = JSON.parse(
              a.description,
            );
            assert(
              spec.title === inventory[1][0] &&
                tiers.includes(name) &&
                [1, 2, 4].includes(concurrency) &&
                !load.some((x) => x.name === name && x.concurrency === concurrency),
              'Unexpected tier',
            );
            assert.equal(samples, concurrency * (name === 'xlsx' && !f123 ? 10 : 30));
            assert(
              [p50, p95, reads, writes, auth].every((n) => Number.isFinite(n) && n >= 0) &&
                reads > 0 &&
                auth <= reads &&
                p50 > 0 &&
                p95 >= p50,
              'Invalid load metrics',
            );
            if (f123 && name === 'stewards') assert(p95 <= 1000, 'Stewardship over budget');
            if (f123 && name === 'xlsx' && concurrency === 4)
              assert(p95 <= 5000, 'Export over budget');
            if (name === 'preview') assert(p95 < 3000 && reads < 150, 'Preview over budget');
            const tier = { name, concurrency, samples, p50, p95, reads, writes, auth };
            if (cycle) {
              const { coldMs, warmMs } = JSON.parse(a.description);
              for (const [series, size] of [
                [coldMs, concurrency],
                [warmMs, samples],
              ])
                assert(
                  Array.isArray(series) &&
                    series.length === size &&
                    series.every((x) => Number.isFinite(x) && x > 0),
                  'Invalid temperature sample',
                );
              const sorted = [...warmMs].sort((a, b) => a - b);
              assert.equal(p50, sorted[Math.ceil(samples * 0.5) - 1]);
              assert.equal(p95, sorted[Math.ceil(samples * 0.95) - 1]);
              Object.assign(tier, { coldMs, warmMs });
            }
            load.push(tier);
          }
        }
      seen.add(spec.id);
      titles.push(spec.title);
    }
    for (const c of suite.suites ?? []) visit(c);
  }
  reports.forEach((report, i) => {
    const { stats } = report;
    assert(
      report.errors.length === 0 &&
        stats.skipped === 0 &&
        stats.flaky === 0 &&
        stats.unexpected === 0 &&
        stats.expected === required[i].length,
      'Unexpected execution counts',
    );
    const start = titles.length;
    visit(report);
    assert.deepEqual(
      titles.slice(start).sort(),
      [...required[i]].sort(),
      'Incomplete or substituted journey set',
    );
  });
  if (cycle) {
    assert.equal(load.length, extended === 'live' ? 0 : 12, 'Incomplete tiers');
    return { ...expected, passed: titles.length, load };
  }
  const matrix = tasks.map(([task, seconds, tests], i) => {
    for (const prefix of tests)
      assert.equal(titles.filter((t) => t.startsWith(prefix)).length, 1, prefix);
    return {
      id: 'UX' + String(i + 1).padStart(2, '0'),
      task,
      seconds,
      actions: i === 8 ? 3 : null,
      tests,
      human: null,
    };
  });

  if (extended) {
    assert.equal(ux.length, segments.size, 'Missing browser segments');
    assert.equal(load.length, tiers.length * 3, 'Missing load tiers');
    return { ...expected, passed: titles.length, matrix, ux, load };
  }
  return { ...expected, passed: titles.length, matrix };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [edition, ...files] = process.argv.slice(2);
  const extended = files[0] === '--f123' ? 'f123' : files[0] === '--e08';
  if (extended) files.shift();
  assert.equal(
    files.length,
    extended ? 3 : 2,
    'Expected functional and capacity reports, plus supplemental for --e08',
  );
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
  }).trim();
  const build = createHash('sha256')
    .update(readFileSync(process.env.REPORT_JOURNEY_ARTIFACT))
    .digest('hex');
  console.log(
    JSON.stringify(
      verify(
        files.map((p) => JSON.parse(readFileSync(p, 'utf8'))),
        { edition, commit, build, run: process.env.REPORT_JOURNEY_RUN },
        extended,
      ),
      null,
      2,
    ),
  );
}
