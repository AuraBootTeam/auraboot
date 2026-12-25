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
export function verify(reports, expected) {
  const { edition, commit, build, run } = expected;
  assert(
    ['oss', 'enterprise'].includes(edition) &&
      /^[a-f0-9]{40}$/.test(commit) &&
      /^[a-f0-9]{64}$/.test(build) &&
      /^[a-zA-Z0-9_-]{8,96}$/.test(run ?? ''),
    'Missing expected identity',
  );
  assert.equal(reports.length, 2);
  const titles = [];
  const seen = new Set();
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      assert.equal(spec.file, 'e2e/designer/report-dataset.spec.ts');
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
        stats.expected === inventory[i].length,
      'Unexpected execution counts',
    );
    const start = titles.length;
    visit(report);
    assert.deepEqual(
      titles.slice(start).sort(),
      [...inventory[i]].sort(),
      'Incomplete or substituted journey set',
    );
  });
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

  return { ...expected, passed: titles.length, matrix };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [edition, journeys, capacity] = process.argv.slice(2);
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
        [journeys, capacity].map((p) => JSON.parse(readFileSync(p, 'utf8'))),
        { edition, commit, build, run: process.env.REPORT_JOURNEY_RUN },
      ),
      null,
      2,
    ),
  );
}
