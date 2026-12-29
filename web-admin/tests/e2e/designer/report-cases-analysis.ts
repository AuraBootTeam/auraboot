import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  regionView,
  type Scenario,
  id,
  post,
  save,
  preview,
  seed,
  block,
  actor,
  sealBlock,
  catalogApi,
  command,
  publishEntry,
  portalApi,
  adminApi,
  physicalSource,
  crossFactCharts,
  exploreUrl,
  exploreOrders,
} from './report-dataset-support';

export const checkPV03ThreeFactsOnOneAuthenticatedBoard: Scenario = async ({ request, page }) => {
  await page.setViewportSize({ width: 1440, height: 1650 });
  const code = id();
  const { doc } = await seed(request);
  doc.charts = crossFactCharts();
  const { pid } = await save(request, code, doc);
  const previewTotals = (await post(request, preview(pid), {})).totals;
  expect(previewTotals).toMatchObject({ actual: 1008, amount: 1008, paid: 680 });
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const run = await sealBlock(page);
  const res = await request.get('/api/report-runs/' + run.runId + '/charts');
  expect(res.ok()).toBeTruthy();
  const { charts } = (await res.json()).data;
  expect(
    charts.map((c: { leaves: { value: string }[] }) =>
      c.leaves.reduce((a, r) => a + Number(r.value), 0),
    ),
  ).toEqual([1008, 1008, 680, 1008]);
  const p = page.getByTestId('pivot');
  await p.locator('summary').click({ timeout: 18000 });
  await expect(p.getByTestId('pivot-total')).toHaveText('1008');

  expect(charts.map((c: { pivotKeys: number[] }) => c.pivotKeys)).toEqual([
    [0, 1],
    [1, 0],
    [1, 0],
    [],
  ]);
  const add = p.getByTestId('pivot-add');
  await expect(add.locator('option').filter({ hasText: /Partial/ })).toHaveCount(0);
  for (const name of ['Orders', 'Receipts'])
    await p.getByRole('button', { name, exact: true }).dragTo(p.locator('[data-drop="compare"]'));
  const ratio = add.locator('option').filter({ hasText: /Sales.*÷ Receipts.*(合计|Sum)$/ });
  await expect(ratio).toHaveCount(1);
  await add.selectOption({ label: (await ratio.textContent())! });
  const totals = p.getByTestId('comparison-total');
  const reconcile = async () => {
    await expect(totals).toHaveText(['1008', '680', '1.482352941176']);
    await expect(p.getByTestId('pivot-coverage').last()).toContainText('1/4');
    const sellers = await p.locator('thead button').allTextContents();
    expect(sellers.slice().sort()).toEqual(['S01', 'S02', 'S03', 'S04']);
    const row = p
      .locator('tbody tr[data-metric="2"]')
      .filter({ has: page.locator('td:last-child').filter({ hasText: /^410$/ }) });
    const bySeller: Record<string, string> = { S01: '250', S02: '160', S03: '—', S04: '—' };
    await expect(row.locator('td')).toHaveText([...sellers.map((key) => bySeller[key]), '410']);
  };
  await reconcile();
  await p.screenshot({ path: test.info().outputPath('cross-facts.png') });
  await p.getByLabel(/透视方案名|View name/).fill(code);
  await p.getByRole('button', { name: /保存透视|Save pivot/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toBeVisible();
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  await p.locator('summary').click({ timeout: 18000 });
  await p.getByRole('button', { name: /读取方案|Load views/ }).click();
  await p.getByRole('button', { name: code, exact: true }).click();
  await reconcile();
  await p.getByRole('button', { name: 'R1', exact: true }).click();
  await expect(totals).toHaveText(['723', '410', '1.763414634146']);
  await p.getByRole('button', { name: /删除方案|Delete view/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toHaveCount(0);
};

export const checkPV04SelfScopeExcludesAPeerReceipt: Scenario = async ({
  browser,
  page,
  request,
}) => {
  const seller = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const self = seller.page.request;
    const { doc, key } = await seed(request, self);
    doc.charts = crossFactCharts();
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receipts',
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S03',
      e2et_order_amount: 900,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
    const { pid } = await save(request, id(), doc);
    expect((await post(request, preview(pid), {})).totals.paid).toBe(1580);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await seller.page.goto('/reports/view/' + pid);
    const job = await sealBlock(seller.page);
    const run = '/api/report-runs/' + job.runId;
    const res = await self.get(run + '/charts');
    expect(res.ok()).toBeTruthy();
    expect(res.headers()['cache-control']).toContain('no-store');
    const receipts = (await res.json()).data.charts[2];
    expect(receipts.pivotKeys).toEqual([1, 0]);
    expect(receipts.leaves.some((r: { path: string[] }) => r.path[0] === 'S03')).toBe(false);
    const p = seller.page.getByTestId('pivot');
    await p.locator('summary').click({ timeout: 18000 });
    await p
      .getByRole('button', { name: 'Receipts', exact: true })
      .dragTo(p.locator('[data-drop="compare"]'));
    await expect(p.getByTestId('comparison-total')).toHaveText('680');
    await expect(p.getByTestId('pivot-coverage')).toContainText('1/4');
    expect((await request.get(run + '/charts')).status()).toBe(404);
    await post(self, run + '/revoke', {});
    expect((await self.get(run + '/charts')).status()).toBe(410);
  } finally {
    await seller.context.close();
  }
};

export const checkPG06OversizedReceiptGroupKeepsNestedChild: Scenario = async ({
  request,
  page,
}) => {
  const { doc, key } = await seed(request, request, true);
  for (let i = 1; i <= 37; i++) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receiptsQ' + String(i).padStart(2, '0'),
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S01',
      e2et_order_amount: 0,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
  }
  doc.page.maxDataRows = 6;
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const trial = page.getByTestId('trial-panel');
  await trial.getByRole('button', { name: /全量重算|Full calculation/ }).click();
  const reads = trial.getByTestId('trial-reads');
  await reads.locator('summary').click();
  const rows = reads.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(
    rows
      .filter({ hasText: /本期|Current/ })
      .filter({ hasText: /数据集 3|Dataset 3/ })
      .locator('td')
      .nth(3),
  ).toHaveText('41');
  await expect(
    rows
      .filter({ hasText: /历史|History/ })
      .locator('td')
      .nth(1),
  ).toHaveText(/数据集 1|Dataset 1/);
  await reads.screenshot({ path: test.info().outputPath('PG06-reads.png') });
  const panel = page.getByTestId('paper-panel');
  await page.getByRole('button', { name: /纸面与输出|Paper and output/ }).click();
  await expect(panel).toHaveAttribute('open', '');
  await panel
    .getByRole('combobox', { name: /页内合计|Page subtotal/ })
    .selectOption({ label: 'M6' });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  const keys = (text: string) => text.match(/P[1-4]\b|Q\d\d\b/g) ?? [];
  const pages: string[][] = [];
  for (let i = 0; i < 9; i++) {
    await expect(sheet).toBeVisible();
    const rowKeys = keys((await sheet.locator('[data-physical]').allTextContents()).join(' '));
    pages.push(rowKeys);
    expect(rowKeys).toHaveLength([4, 6, 6, 6, 6, 6, 5, 1, 1][i]);
    if (i === 6) {
      await expect(sheet).toContainText('325');
      await expect(sheet).toContainText('75');
      await sheet.screenshot({ path: test.info().outputPath('PG06.png') });
    }
    if (i < 8) await panel.getByRole('button', { name: /下一页|Next page/ }).click();
  }
  await expect(sheet).toContainText('328');
  expect(pages.flat().sort()).toEqual([
    'P1',
    'P2',
    'P3',
    'P4',
    ...Array.from({ length: 37 }, (_, i) => 'Q' + String(i + 1).padStart(2, '0')),
  ]);
  for (const format of ['pdf', 'xlsx']) {
    const download = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const path = test.info().outputPath('nested.' + format);
    await (await download).saveAs(path);
    if (format === 'xlsx') {
      const XLSX = await import('xlsx');
      const book = XLSX.read(readFileSync(path), { type: 'buffer' });
      expect(
        book.SheetNames.map((name) => keys(XLSX.utils.sheet_to_csv(book.Sheets[name]))),
      ).toEqual(pages);
    } else {
      const { execFileSync } = await import('node:child_process');
      const pdf = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })
        .split('\f')
        .filter((x) => x.trim());
      expect(pdf.map(keys)).toEqual(pages);
    }
  }
};

export const checkAI03MapAMergedHeaderAndCompare: Scenario = async (
  { request, page },
  testInfo,
) => {
  const code = id(),
    modelCode = await physicalSource(
      request,
      'Budget',
      { period: 'string', area: 'string', actual: 'decimal', budget: 'decimal' },
      [
        { period: 'Jan', area: 'East', actual: 30, budget: 10 },
        { period: 'Feb', area: 'East', actual: 40, budget: 50 },
        { period: 'Jan', area: 'West', actual: 5, budget: 45 },
      ],
    );
  const document = block({ kind: 'model', modelCode }, modelCode + '_area', modelCode + '_actual');
  const ds = document.datasets[0];
  ds.fields[0].label = '地区';
  ds.fields[1].label = '销售金额';
  ds.fields.push({ id: modelCode + '_period', label: '期间', type: 'string', nullable: false });
  ds.grain.push(modelCode + '_period');
  ds.fields.push({ id: modelCode + '_budget', label: '预算', type: 'decimal', nullable: false });
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /行业模板市场|Industry templates/).click();
  const guide = page.getByTestId('report-guide'),
    prompt = guide.getByLabel(/分析需求|Analysis request/);
  await prompt.fill('unknown');
  const xlsx = await import('xlsx'),
    book = xlsx.utils.book_new(),
    sheet = xlsx.utils.aoa_to_sheet([
      ['地区', '销售'],
      [null, '金额', '日期'],
      ['Fake', 999999],
    ]);
  sheet['!merges'] = ['A1:A2', 'B1:C1'].map((ref) => xlsx.utils.decode_range(ref));
  xlsx.utils.book_append_sheet(book, sheet, 'data');
  await guide.getByLabel(/匹配 Excel 表头|Match Excel headers/).setInputFiles({
    name: 'budget.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx', bookSST: true }),
  });
  await expect(prompt).toHaveValue(new RegExp(modelCode + '_area.*' + modelCode + '_actual'));
  const compare = guide.getByTestId('alternatives').getByRole('button', { name: /对比|compare/ });
  await compare.click();
  await guide.getByRole('button', { name: /撤销建议|Undo suggestion/ }).click();
  await compare.click();
  for (const kind of ['block', 'cellGrid']) {
    if (kind === 'cellGrid') await prompt.fill('按 地区 对比 销售金额 与 预算 表格');
    await guide.getByRole('button', { name: /生成建议并试算|Suggest and run trial/ }).click();
    await expect(guide.getByTestId('advice')).toContainText(kind);
    const ask = guide.getByLabel(/问数|Ask/),
      answer = guide.getByTestId('answer');
    await ask.fill('最高');
    await expect(answer).toContainText('East · 70');
    const target = guide.getByLabel(/分析指标|Metric to inspect/);
    await target.selectOption('comparison');
    await expect(answer).toContainText('East · 60');
    await target.selectOption('indicator');
    await ask.fill('最大差异');
    await expect(answer).toContainText('West · 5 − (45) · -40');
    await guide.screenshot({ path: testInfo.outputPath('AI03-' + kind + '.png') });
  }
  await guide.getByRole('button', { name: /确认使用草稿|Use this draft/ }).click();
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const saved = (
    await (await request.get('/api/report-definitions/' + page.url().split('/').pop())).json()
  ).data.dsl;
  expect(saved.measures[1].field).toBe(modelCode + '_budget');
  expect(JSON.stringify(saved)).not.toContain('999999');
  await page.reload();
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText('105');
  const pid = page.url().split('/').pop()!;
  const { release, outputs } = await import('./report-output-c05');
  await release(request, pid, 1);
  await page.goto('/reports/view/' + pid);
  const run = await sealBlock(page);
  const { result } = await outputs(page, run, 'industry-budget');
  for (const pages of Object.values(result)) {
    const text = pages.join(' ');
    for (const expected of ['East', 'West', '105', '75']) expect(text).toContain(expected);
    expect(text).not.toContain('999999');
  }
};

export const checkR4AnalysisCenterOpensResourcesFavoritesOperations: Scenario = async (
  { page, request },
  info,
) => {
  const { cmd, code } = await publishEntry(request);
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  document.title = code;
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'DRAFT',
    recipe: { document, joins: [] },
  });
  await page.goto('/home');
  await page.getByTestId('open-analysis-center').click();
  const center = page.getByTestId('analysis-center');
  const primary = center.getByTestId('workspace-action');
  await expect(primary).toBeVisible();
  const contrast = await primary.evaluate((el) => {
    const luminance = (rgb: string) => {
      const [r, g, b] = (rgb.match(/[0-9.]+/g) ?? []).map(Number).map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    };
    const { color, backgroundColor } = getComputedStyle(el);
    if (!backgroundColor.startsWith('rgb(')) return 0;
    const a = luminance(color);
    const b = luminance(backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  const asset = center.getByTestId('asset-report-' + cmd.pid);
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  const period = center.getByRole('button', { name: /期间与认证|Period and certification/ });
  await expect(period).toHaveAttribute('aria-expanded', 'false');
  await period.click();
  await center.getByLabel(/业务月份|Business month/).fill('2024-02');
  const recover = center.getByRole('button', { name: /忽略期间重搜|Search without period/ });
  await expect(recover).toBeVisible();
  await expect(asset).toHaveCount(0);
  await recover.click();
  await expect(center.getByRole('searchbox')).toHaveValue(code);
  await expect(asset).toBeVisible();
  await asset.getByRole('button').click();
  await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await center.getByTestId('center-favorite').click();
  // Navigation remounts the search input. Wait for the new section before typing.
  await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  await page.screenshot({ path: info.outputPath('favorite.png') });
  const opened = page.waitForResponse(
    (r) =>
      r.url().endsWith(portalApi) &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON().action === 'OPEN',
  );
  await asset.getByRole('link').click();
  expect((await opened).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
  await page.goto('/home?workspace=analysis#recent');
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  await center.getByTestId('center-tasks').click();
  await expect(center.getByTestId('report-task-center')).toHaveAttribute('open', '');
  await center.getByTestId('center-manage').click();
  await expect(center.getByTestId('report-operations')).toBeVisible();
  await center.getByTestId('center-dataset').click();
  await center.getByRole('searchbox').fill(code);
  await page.setViewportSize({ width: 390, height: 844 });
  const item = center.getByTestId('asset-dataset-' + code);
  await expect(item).toBeVisible();
  await expect.poll(() => center.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const overlay = page.getByTestId('sidebar-mobile-backdrop');
  if (await overlay.isVisible()) await overlay.click({ position: { x: 370, y: 380 } });
  await expect(overlay).not.toBeVisible();
  await item.getByRole('link').click({ trial: true });
  await page.screenshot({ path: info.outputPath('resources.png'), animations: 'disabled' });
  await item.getByRole('link').click();
  await expect(page.getByTestId('dataset-studio').getByLabel(/共享编码|Shared code/)).toHaveValue(
    code,
  );
};

export const checkR4AnalysisCenterIsolatesReadersAndDrops: Scenario = async (
  { page, browser, request },
  info,
) => {
  const { doc } = await seed(request, request, true);
  const code = id();
  doc.title = code;
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  try {
    const member = reader.page;
    const folder = id();
    await post(request, adminApi, { action: 'MOVE', folder, pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: false,
      share: false,
      export: false,
      entry: false,
      schedule: false,
    };
    await post(request, adminApi, policy);
    await member.goto('/home?workspace=analysis');
    const center = member.getByTestId('analysis-center');
    await expect(center.getByTestId('workspace-role')).toHaveText(/阅读工作区|Reader workspace/);
    await center.getByRole('searchbox').fill(code);
    await center.getByTestId('topics').getByRole('button', { name: folder, exact: true }).click();
    await expect(center.getByTestId('topics')).toContainText(folder + ' ×');
    await expect(center.getByTestId('discovery')).toHaveCount(0);
    const asset = center.getByTestId('asset-report-' + pid);
    await expect(asset).toBeVisible();
    await expect(center.getByTestId('center-manage')).toHaveCount(0);
    await expect(center.getByTestId('center-dataset')).toHaveCount(0);
    await asset.getByRole('button').click();
    await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    await center.getByTestId('center-favorite').click();
    await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
    await expect(asset).toBeVisible();
    expect(
      (await (await request.get(portalApi)).json()).data.some(
        (row: { pid: string }) => row.pid === pid,
      ),
    ).toBe(false);
    await member.screenshot({ path: info.outputPath('reader.png') });
    await asset.getByRole('link').click();
    const compare = member.getByTestId('reading-analysis');
    await compare.getByRole('button', { name: /固定本页对照|Pin page/ }).click({ timeout: 25000 });
    await expect(compare.getByTestId('reference-page')).toBeVisible();
    const other = await actor(
      page,
      browser,
      ['model.e2et_order.read', 'e2et.order.read'],
      'all',
      false,
    );
    try {
      await post(request, adminApi, { ...policy, revision: 1, subject: other.roleCode });
      await expect(member.getByTestId('reader-shield')).toBeVisible({ timeout: 15000 });
      await expect(compare).toHaveCount(0);
      await member.goBack();
      await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
      await other.page.goto('/home?workspace=analysis');
      const second = other.page.getByTestId('analysis-center');
      await second.getByRole('searchbox').fill(code);
      const separate = second.getByTestId('asset-report-' + pid);
      await expect(separate.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
      await separate.getByRole('link').click();
      await expect(other.page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
    } finally {
      await other.context.close();
    }
    await center.getByTestId('center-refresh').click();
    await expect(center.getByRole('status')).toContainText(/没有匹配|No matching/);
    await expect(asset).toHaveCount(0);
    await member.goto('/reports/view/' + pid);
    await expect(
      member.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
    await member.goto('/home?workspace=analysis#manage');
    await expect(center.getByRole('alert')).toBeVisible();
    await expect(center.getByTestId('report-operations')).toHaveCount(0);
  } finally {
    await reader.context.close();
  }
};

export const checkR5ModelPivotReconcilesD04RankedTuples: Scenario = async (
  { page, request },
  info,
) => {
  const code = await exploreOrders(request);
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.goto('/home?workspace=analysis');
  await page.getByRole('link', { name: /自助分析|^Explore$/ }).click({ timeout: 45000 });
  await command(page, /选择业务模型|Choose business model/).click();
  await page.getByLabel(/报表标题|Report title/).fill(code);
  await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order', { timeout: 20000 });
  for (const name of ['title', 'remark', 'amount', 'status']) {
    const field = page.locator('input[type=checkbox][value="e2et_order_' + name + '"]');
    await field.check();
    if (name === 'amount') await field.locator('../..').getByRole('checkbox').last().check();
  }
  await command(page, /开始设计|Start designing/).click();
  await page.getByLabel(/筛选字段|Filter field/).selectOption('e2et_order_title');
  await page.getByLabel(/筛选值|Filter value/).fill(code);
  await command(page, /添加筛选|Add filter/).click();
  for (const [f, a] of [
    ['remark', 'rows'],
    ['status', 'columns'],
    ['amount', 'measures'],
  ]) {
    await page.getByTestId('field-e2et_order_' + f).dragTo(page.getByTestId('axis-' + a));
  }
  await command(page, /交换行列|Swap axes/).click();
  for (const [label, op] of [
    ['Orders', 'countRows'],
    ['Mean', 'derived'],
  ]) {
    await command(page, /新增计算指标|New calculation/).click();
    await page.getByLabel(/指标名称|Measure name/).fill(label);
    await page.getByLabel(/计算方式|Calculation/).selectOption(op);
    await command(page, /添加指标|Add measure/).click();
  }
  const run = command(page, /运行分析|Run analysis/),
    result = page.getByTestId('explore-result');
  await run.click();
  await expect(result).toContainText('Mean 30', { timeout: 20000 });
  await expect(result.getByRole('table')).toContainText('North');
  await page.screenshot({ path: info.outputPath('pivot.png'), fullPage: true });
  await result.getByRole('button', { name: '20', exact: true }).click();
  await expect(result.getByRole('table')).toContainText('29');
  await expect(result.getByRole('table')).toContainText('11');
  await expect(result.getByRole('table')).not.toContainText('50');
  await command(page, /返回汇总|Back to summary/).click();
  await expect(result).toContainText('Mean 30');
  await page.getByLabel('Top N').fill('1');
  await expect(result.getByRole('table')).not.toContainText('North');
  await expect(result.getByRole('table')).toContainText('South');
  await command(page, /柱状图|Bars/).click();
  await expect(result.locator('svg')).toBeVisible();
  await command(page, /保存方案|Save plan/).click();
  await expect(page.getByText(/方案已保存|Plan saved/)).toBeVisible();
  const file = page.waitForEvent('download');
  await command(page, /导出方案|Export plan/).click();
  const path = await (await file).path();
  expect(readFileSync(path, 'utf8')).not.toContain('North');
  await page.reload();
  await page.getByRole('button', { name: code }).click();
  await expect(page.getByLabel('Top N')).toHaveValue('1');
  await run.click();
  await expect(result.locator('svg')).toBeVisible();
  await command(page, /返回方案|Back to plans/).click();
  await page.getByLabel(/导入方案|Import plan/).setInputFiles(path);
  await run.click();
  await expect(result).toContainText('Mean 30');
  const link = page.getByRole('link', { name: /打开生成结果|Open result/ });
  for (const [label, kind] of [
    [/生成区块报表|Create Block/, 'block'],
    [/生成自由表格|Create CellGrid/, 'cellGrid'],
  ] as const) {
    await command(page, label).click();
    await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
    await expect(link).toBeVisible({ timeout: 15000 });
    const pid = (await link.getAttribute('href'))!.split('/').pop();
    const dsl = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    expect(dsl.layout.kind).toBe(kind);
    const paper = await post(request, '/api/report-definitions/paper', {
      trial: { code, dsl, parameters: {} },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    });
    const values = paper.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
      p.lines.flatMap((l) => l.boxes.map((b) => Number(b.raw))),
    );
    expect(dsl.analysisOrder).toMatchObject({ direction: 'desc', top: 1 });
    expect(values).toEqual(expect.arrayContaining([50, 90, 30]));
    expect(values).not.toContain(40);
    expect(values).not.toContain(20);
    const reversed = await post(request, '/api/report-definitions/paper', {
      trial: {
        code,
        dsl: { ...dsl, analysisOrder: { ...dsl.analysisOrder, direction: 'asc' } },
        parameters: {},
      },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    });
    const ascending = reversed.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
      p.lines.flatMap((line) => line.boxes.map((box) => Number(box.raw))),
    );
    expect(ascending).toEqual(expect.arrayContaining([20, 40, 90, 30]));
    expect(ascending).not.toContain(50);
  }
  await command(page, /生成个人看板|Create dashboard/).click();
  await expect(link).toHaveAttribute('href', /dashboards\/view/);
  await link.click();
  await page.waitForURL('**/dashboards/view/*');
  await expect(command(page, /刷新分析|Refresh analysis/)).toBeVisible({ timeout: 15000 });
  await expect(result).toContainText('Mean 30', { timeout: 20000 });
  await result.locator('[data-mark] rect').first().click();
  const trail = page.getByTestId('drill-path');
  await expect(trail).toContainText(/上钻|Drill up/);
  await expect(page.getByTestId('record-actions').getByRole('link').first()).toHaveAttribute(
    'href',
    /^\/p\/e2et_order\/view\//,
  );
  await trail.getByRole('button', { name: /上钻|Drill up/ }).click();
  await expect(result).toContainText('Mean 30');
  await expect(result.locator('svg')).toBeVisible();
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true });
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'South',
    e2et_order_amount: 70,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  await command(page, /刷新分析|Refresh analysis/).click();
  await expect(result).toContainText('Mean 40');
};

export const checkR5SharedDatasetPinsTheRevisionAnd: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const code = await exploreOrders(request);
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  document.title = code;
  const ds = document.datasets[0];
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: 'Title' });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  ds.grain = ['e2et_order_amount'];
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  await page.goto(exploreUrl);
  await command(page, /引用共享数据集|Use shared dataset/).click({ timeout: 30000 });
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /开始分析|Start analysis/).click();
  await page.getByTestId('field-e2et_order_remark').getByRole('button').first().click();
  await page.getByTestId('field-e2et_order_amount').getByRole('button').last().click();
  const trial = page.waitForRequest((r) => r.url().endsWith('/api/report-definitions/trial'));
  await command(page, /运行分析|Run analysis/).click();
  const payload = (await trial).postDataJSON();
  expect(payload.dsl.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
  await expect(page.getByTestId('explore-result')).toContainText('90');
  await test.step('R7 follow the total into its pinned shared recipe', async () => {
    const trace = page.getByTestId('explore-result').getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await expect(trace.getByTestId('lineage-focus')).toContainText('90');
    await expect(trace.getByTestId('lineage-inputs')).toContainText(code + ' v1');
    await expect(trace.getByTestId('trace-values')).toBeVisible();
    await expect(trace.getByTestId('trace-context')).toBeVisible();
    await trace.screenshot({ path: test.info().outputPath('steps.png') });
  });
  await page.screenshot({ path: test.info().outputPath('shared.png'), fullPage: true });
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  try {
    await reader.page.goto(exploreUrl);
    await expect(reader.page.getByTestId('analysis-center')).toContainText(/权限|unavailable/);
    await expect(reader.page.getByLabel(/导入方案|Import plan/)).toHaveCount(0);
    expect(
      (await reader.page.request.post('/api/report-definitions/trial', { data: payload })).status(),
    ).toBe(403);
  } finally {
    await reader.context.close();
  }
  const analyst = await actor(
    page,
    browser,
    [
      'report.analysis.explore',
      'model.e2et_order.read',
      'e2et.order.read',
      'dashboard.read',
      'dashboard.update',
    ],
    'all',
    false,
    false,
  );
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const tab = analyst.page;
    await tab.goto(exploreUrl);
    await command(tab, /浏览业务目录|Browse business data/).click({ timeout: 30000 });
    const directory = tab.getByTestId('business-catalog');
    await directory.getByRole('searchbox').fill(code);
    await directory.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
    await tab.getByTestId('field-e2et_order_remark').getByRole('button').first().click();
    await tab.getByTestId('field-e2et_order_amount').getByRole('button').last().click();
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toContainText('90', { timeout: 20000 });
    await expect(tab.getByTestId('prepare-reader')).toHaveCount(0);
    await expect(command(tab, /生成区块报表|Create Block|导出方案|Export plan/)).toHaveCount(0);
    await tab.getByLabel('Top N', { exact: true }).fill('1');
    await command(tab, /保存方案|Save plan/).click();
    await expect(tab.getByText(/方案已保存|Plan saved/)).toBeVisible();
    await tab.reload();
    await tab.getByRole('button', { name: code, exact: true }).click();
    await expect(tab.getByLabel('Top N', { exact: true })).toHaveValue('1');
    await tab.getByTestId('center-all').click();
    const hub = tab.getByTestId('analysis-center');
    await expect(hub.getByTestId('workspace-role')).toHaveText(/分析工作区|Analyst workspace/);
    const watch = hub.getByTestId('home-pulse');
    await watch.getByRole('combobox').selectOption(code);
    await expect(watch.getByTestId('metric-pulse')).toBeVisible();
    await tab.screenshot({ path: test.info().outputPath('watch.png') });
    // The outgoing exploration also has a field search while the route changes.
    const assets = hub.getByRole('searchbox', {
      name: /搜索报表、看板|Search reports, dashboards/,
    });
    await assets.fill(code);
    const matches = hub.getByTestId('discovery');
    await expect(matches.getByRole('link')).toHaveCount(2);
    await matches.getByTestId('source-match-' + code).click();
    await expect(directory.getByRole('searchbox')).toHaveValue(code);
    await command(tab, /返回搜索结果|Back to search results/).click();
    await expect(assets).toHaveValue(code);
    await matches.getByTestId('saved-match-' + code).click();
    await expect(tab.getByLabel('Top N', { exact: true })).toHaveValue('1');
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toContainText('South');
    await expect(tab.getByTestId('explore-result')).not.toContainText('North');
    const answer = await post(tab.request, '/api/aurabot/v2/skill/execute', {
      skillName: 'chat-bi',
      params: { action: 'shared', sharedPlan: payload.dsl },
      idempotencyKey: randomUUID(),
    });
    const live = await post(tab.request, '/api/report-datasets/explore', payload);
    expect(answer.payload.groups).toEqual(live.groups);
    expect(answer.payload.totals).toEqual(live.totals);
    await tab.getByTestId('explore-result').scrollIntoViewIfNeeded();
    await tab.screenshot({ path: test.info().outputPath('explorer.png'), fullPage: true });
    for (const path of [
      '/api/report-definitions/trial',
      '/api/report-definitions',
      '/api/report-publications/' + code,
    ]) {
      expect((await tab.request.post(path, { data: payload })).status()).toBe(403);
    }
    await command(tab, /生成个人看板|Create dashboard/).click();
    const link = tab.getByRole('link', { name: /打开生成结果|Open result/ });
    const board = await tab.context().newPage();
    await board.goto((await link.getAttribute('href', { timeout: 15000 }))!);
    await expect(board.getByTestId('explore-result')).toContainText('South', { timeout: 30000 });
    await expect(board.getByTestId('explore-result')).not.toContainText('North');
    await board.close();
    const other = denied.page;
    await other.goto('/home?workspace=analysis');
    await expect(other.getByTestId('center-explore')).toHaveAttribute('aria-current', 'page');
    await expect(other.getByTestId('center-manage')).toHaveCount(0);
    await expect(other.getByText(/保存方案后|Saved plans can/)).toBeVisible();
    await expect(other.getByRole('button', { name: code, exact: true })).toHaveCount(0);
    const base = '/api/report-datasets/explore';
    const catalog = await other.request.get(base + '/published');
    expect(catalog.ok()).toBeTruthy();
    expect(await catalog.text()).not.toContain(code);
    const blocked = await other.request.post(base, { data: payload });
    expect(blocked.status()).toBe(403);
    await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toHaveCount(0);
    await expect(tab.getByText(/操作失败|Check fields/)).toBeVisible();
    await tab.getByTestId('center-all').click();
    await expect(watch.getByRole('alert')).toBeVisible();
    await expect(watch.getByTestId('metric-pulse')).toHaveCount(0);
  } finally {
    await analyst.context.close();
    await denied.context.close();
  }
};

export const checkI09Partitions: Scenario = async ({ page, request }, info) => {
  const code = await exploreOrders(request);
  for (const [region, value] of [
    ['East', 17],
    ['West', 15],
    ['Outside', 500],
  ] as const) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: value,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  await regionView(page, code, code);
  const result = page.getByTestId('explore-result');
  await expect(result).toContainText('Outside');
  const panel = page.getByTestId('explore-segments');
  await panel.locator('summary').click();
  await panel.getByLabel(/成员字段|Member field/).selectOption('e2et_order_remark');
  await panel.getByLabel(/分组名称|Group name/).fill('Coast');
  const input = panel.getByLabel(/原始成员|Original members/);
  await input.fill('East,West');
  await command(page, /添加规则|Add rule/).click();
  await panel.getByLabel(/规则类型|Rule type/).selectOption('set');
  await input.fill('North,South,East,West');
  await command(page, /添加规则|Add rule/).click();
  await panel.getByLabel(/下钻顺序|Drill path/).selectOption('e2et_order_status');
  const run = command(page, /运行分析|Run analysis/);
  await run.click();
  await expect(result).not.toContainText('Outside');
  await result
    .getByRole('row')
    .filter({ hasText: 'Coast' })
    .getByRole('button', { name: /^32(\.00)?$/ })
    .click();
  await expect(result).toContainText('draft');
  await command(page, /返回汇总|Back to summary/).click();
  await expect(result).toContainText('Coast');
  await page.getByLabel('Top N').fill('1');
  const other = panel.getByRole('checkbox');
  await other.check();
  await command(page, /撤销分析操作|Undo analysis change/).click();
  await expect(other).not.toBeChecked();
  await command(page, /重做分析操作|Redo analysis change/).click();
  await expect(other).toBeChecked();
  await run.click();
  const rows = result.getByRole('row');
  await expect(rows.filter({ hasText: 'South' })).toContainText('50');
  await expect(rows.filter({ hasText: /其他|Other/ })).toContainText('72');
  await expect(result).toContainText('122');
  await result.screenshot({ path: info.outputPath('partitions.png') });
  for (const label of [/生成区块报表|Create Block/, /生成自由表格|Create CellGrid/]) {
    await command(page, label).click();
    await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
    const link = page.getByRole('link', { name: /打开生成结果|Open result/ });
    await expect(link).toBeVisible();
    const pid = (await link.getAttribute('href'))!.split('/').pop();
    const dsl = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    expect(dsl.analysisBuckets).toHaveLength(2);
    const paper = await post(request, '/api/report-definitions/paper', {
      trial: { code, dsl, parameters: {} },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    });
    const amounts = paper.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
      p.lines.flatMap((l) => l.boxes.map((b) => Number(b.raw))),
    );
    expect(amounts).toEqual(expect.arrayContaining([50, 72]));
    expect(amounts).not.toContain(500);
  }
};
