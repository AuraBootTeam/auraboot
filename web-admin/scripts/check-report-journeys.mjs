// Input: one Playwright JSON run for the functional journeys, one isolated D13 replay.
// No traces, user identifiers, database queries or human timing estimates enter the summary.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const tasks = [
  ['找到当月报表', 30, ['D01 D02 block', 'D01 D02 cellGrid']],
  ['查询上月明细并下载', 60, ['D01 D02 block', 'D01 D02 cellGrid', 'D05 D06 quick block']],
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
const [edition, journeys, capacity] = process.argv.slice(2);
assert(
  ['oss', 'enterprise'].includes(edition) && journeys && capacity,
  'Expected edition, journeys.json and capacity.json',
);
const titles = [];
function visit(suite) {
  for (const spec of suite.specs ?? []) {
    assert(
      spec.file.endsWith('designer/report-dataset.spec.ts') && spec.ok && spec.tests.length === 1,
      spec.title,
    );
    const [test] = spec.tests;
    assert(
      test.projectName === 'chromium' &&
        test.status === 'expected' &&
        test.results.length === 1 &&
        test.results[0].status === 'passed',
      spec.title,
    );
    titles.push(spec.title);
  }
  for (const child of suite.suites ?? []) visit(child);
}
for (const file of [journeys, capacity]) {
  const run = JSON.parse(readFileSync(file, 'utf8'));
  assert(
    !run.errors.length &&
      !run.stats.unexpected &&
      !run.stats.flaky &&
      !run.stats.skipped &&
      run.stats.expected > 0,
    file,
  );
  const count = titles.length;
  visit(run);
  assert.equal(titles.length - count, run.stats.expected);
  if (file === capacity)
    assert(run.stats.expected === 1 && titles.at(-1).startsWith('D13 compare'));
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
console.log(JSON.stringify({ edition, passed: titles.length, matrix }, null, 2));
