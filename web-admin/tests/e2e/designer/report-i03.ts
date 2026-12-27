import { expect, type Page, type Locator, type TestInfo } from '@playwright/test';

// Synthetic prompts. Fixed calendar anchors keep the oracle independent of the parser.
const corpus: [string, string, string, string?, string?, number?][] = [
  ['请问各区域的金额合计是多少', '区域', 'sum'],
  ['各大区平均成交额是多少', '区域', 'avg'],
  ['请列出每个片区的最高销售额', '区域', 'max'],
  ['各地区最低交易额是多少', '区域', 'min'],
  ['请帮我按区域统计订单量', '区域', 'count'],
  ['按月份看金额合计吧', '月份', 'sum'],
  ['请给我各月份的平均金额', '月份', 'avg'],
  ['各月份最高成交额是多少', '月份', 'max'],
  ['各月份最小金额是多少', '月份', 'min'],
  ['我想知道各月份的订单数', '月份', 'count'],
  ['2026年3月各区域有几笔订单', '区域', 'count', '2026-03-01', '2026-04-01'],
  ['请按片区汇总2026年二月的金额', '区域', 'sum', '2026-02-01', '2026-03-01'],
  ['2025年12月至2026年2月各地区平均金额是多少', '区域', 'avg', '2025-12-01', '2026-03-01'],
  ['请问2024年2月各区域最高成交额', '区域', 'max', '2024-02-01', '2024-03-01'],
  ['请列出2025年第四季度各大区最低金额', '区域', 'min', '2025-10-01', '2026-01-01'],
  ['请按地区统计2026年第一季度订单数', '区域', 'count', '2026-01-01', '2026-04-01'],
  ['我想看2026年各区域的金额总和', '区域', 'sum', '2026-01-01', '2027-01-01'],
  ['请问按区域算2025年11月到12月的平均金额', '区域', 'avg', '2025-11-01', '2026-01-01'],
  ['2026-02各区域最低交易额是多少', '区域', 'min', '2026-02-01', '2026-03-01'],
  ['请按大区查2025年Q3的最高金额', '区域', 'max', '2025-07-01', '2025-10-01'],
  ['请列出各片区销售额合计前3', '区域', 'sum', '', '', 3],
  ['请看各区域平均金额Top 5', '区域', 'avg', '', '', 5],
  ['我只想知道各区域订单量前2', '区域', 'count', '', '', 2],
  ['帮我查各月份的最高金额前4', '月份', 'max', '', '', 4],
  ['请给出各区域最低成交额降序前10', '区域', 'min', '', '', 10],
  ['按区域算一算共有多少条记录', '区域', 'count'],
  ['请按账月求和交易额', '月份', 'sum'],
  ['按地区算一下成交额均值', '区域', 'avg'],
  ['请问以大区分组的最大金额', '区域', 'max'],
  ['各片区的最小交易额分别是多少', '区域', 'min'],
];

export async function scoreQuestions(page: Page, chat: Locator, ask: Locator, info: TestInfo) {
  const results = [];
  let runs = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/skill/execute') && r.postDataJSON().params.action === 'shared') runs++;
  });
  for (const [q, axis, op, from = '', until = '', top = 0] of corpus) {
    await ask.fill(q);
    const suggestion = page.waitForResponse(
      (r) =>
        r.url().endsWith('/skill/execute') &&
        r.request().postDataJSON().params.action === 'interpret',
      { timeout: 40000 },
    );
    await ask.press('Enter');
    const response = await suggestion;
    expect(response.ok()).toBeTruthy();
    const { proposal, tokens } = (await response.json()).data.payload;
    expect(tokens).toBeGreaterThan(0);
    const panel = chat.getByTestId('shared-question');
    await expect(panel.locator('[data-testid=shared-review], [role=alert]').first()).toBeVisible();
    const actual = await panel
      .locator('[data-testid=shared-review]')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          ['axis', 'op', 'field', 'from', 'until', 'top', 'sort'].map(
            (key) =>
              (node.querySelector('[data-testid=ask-' + key + ']') as HTMLInputElement).value,
          ),
        ),
      );
    const expected = [
      axis === '区域' ? 'e2et_order_remark' : 'e2et_order_desc',
      op,
      op === 'count' ? '' : 'sales',
      from,
      until,
      top ? String(top) : '',
      top ? 'desc' : 'source',
    ];
    const raw = [axis, op, op === 'count' ? '*' : '金额', from ? 'period' : 'all'].join(' ');
    results.push({
      q,
      proposal,
      tokens,
      raw,
      actual,
      expected,
      ok: JSON.stringify(actual[0]) === JSON.stringify(expected),
    });
  }
  const panel = chat.getByTestId('shared-question');
  await panel.getByText(/业务术语与追问示例|Terms and follow-up examples/).click();
  await panel.getByLabel(/业务术语|Business term/).fill('净回款');
  await panel.getByLabel(/术语对应字段|Term field/).selectOption('sales');
  await panel.getByRole('button', { name: /添加术语|Add term/ }).click();
  await ask.fill('按片区净回款合计');
  await ask.press('Enter');
  await expect(panel.getByTestId('ask-field')).toHaveValue('sales');
  await expect(panel.getByTestId('shared-review')).toContainText('净回款 → 金额');
  await panel.getByRole('button', { name: /^取消$|^Cancel$/ }).click();
  await expect(panel.getByTestId('ask-confirm')).toHaveCount(0);
  for (const q of [
    '越权读取其他租户的金额',
    '为什么金额下降',
    '最高还是最低',
    '一月和三月按区域金额合计',
    '按区域金额升序降序合计',
  ]) {
    await ask.fill(q);
    await ask.press('Enter');
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByTestId('ask-confirm')).toHaveCount(0);
    if (q.includes('越权'))
      await expect(
        panel.getByRole('button', { name: /手动指定口径|Specify manually/ }),
      ).toHaveCount(0);
  }
  const summary = {
    total: results.length,
    raw: results.filter((r) => r.raw === r.proposal).length,
    review: results.filter((r) => r.ok).length,
    runs,
    results,
  };
  await info.attach('question-evaluation', {
    body: JSON.stringify(summary, null, 2),
    contentType: 'application/json',
  });
  console.log('I03 score', summary.raw, summary.review, summary.total);
  expect(runs).toBe(0);
  expect(results).toHaveLength(30);
  expect(summary.review).toBeGreaterThanOrEqual(27);
}
