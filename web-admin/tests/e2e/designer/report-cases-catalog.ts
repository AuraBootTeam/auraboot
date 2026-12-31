import { beginSegment } from './report-e08';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole } from '../rbac/rbac-helpers';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  seed,
  block,
  actor,
  jobStatus,
  sealBlock,
  catalogApi,
  command,
  orderEntry,
  publishEntry,
  industryData,
  publishIndustry,
  physicalSource,
  exploreUrl,
  exploreOrders,
  regionView,
  anomalyOrders,
  confirmPersonalTask,
  anomalyQuestion,
} from './report-dataset-support';

export const checkD01D02ModeFromCatalogToResults =
  (mode: string): Scenario =>
  async ({ page, request }, info) => {
    const code = id(),
      key = id();
    for (const [title, area, amount] of [
      [code, 'West', 325],
      [key, 'North', 285],
    ]) {
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: title,
        e2et_order_remark: area,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const doc = orderEntry(code);
    delete doc.fill;
    if (mode === 'cellGrid') doc.layout.cells.push(load('charts.cellgrid').layout.cells[1]);
    const measure = id();
    const automatic = mode === 'block';
    if (automatic) {
      const table = block(
        { kind: 'model', modelCode: 'e2et_order' },
        'e2et_order_remark',
        'e2et_order_amount',
      );
      table.measures[0].label = measure;
      table.datasets[0].fields.push({
        id: 'e2et_order_title',
        type: 'string',
        nullable: false,
        label: 'Title',
      });
      table.datasets[0].filters = doc.datasets[0].filters;
      Object.assign(doc, table, { title: code });
    }
    doc.parameters = [
      {
        id: 'recordKey',
        kind: 'text',
        input: 'user',
        required: true,
        label: '订单编号',
        ...(automatic ? { default: code } : {}),
      },
    ];
    doc.datasets[0].filters[0].value = { kind: 'param', param: 'recordKey' };
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    let starts = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/report-runs') && r.method() === 'POST') starts++;
    });
    await page.goto('/home');
    await page.getByTestId('open-analysis-center').click();
    const center = page.getByTestId('analysis-center');
    await center
      .getByTestId('center-shortcuts')
      .getByRole('button', { name: /查看报表|Reports/ })
      .click();
    await expect(center.getByTestId('workspace-role')).toHaveText(/管理工作区|Administration/);
    if (automatic) {
      await center.getByRole('searchbox').fill(measure);
      await expect(center.getByTestId('asset-report-' + pid)).toContainText(
        /命中报表指标|Matched report measure/,
      );
    }
    await center.getByRole('searchbox').fill(code);
    const link = center.getByTestId('asset-report-' + pid).getByRole('link');
    await expect(link).toHaveCount(1);
    await expect(link).toBeVisible();
    await center.screenshot({ path: info.outputPath('center.png') });
    await link.click();
    const reader = page.getByTestId('reader-query'),
      run = reader.getByRole('button', { name: /^查询$|^Run query$/ });
    const input = page.getByLabel('订单编号');
    const result = reader.getByTestId('sealed-preview');
    if (!automatic) {
      await expect(run).toBeDisabled({ timeout: 20000 });
      expect(starts).toBe(0);
      await input.fill(code);
      await run.click();
    }
    await expect(result).toContainText('West', { timeout: 30000 });
    expect(starts).toBe(1);
    const personal = page.getByTestId('personal-queries');
    await personal.locator('summary').click();
    await personal.getByLabel(/方案名称|Query name/).fill('West orders');
    await personal.getByRole('button', { name: /保存当前条件|Save filters/ }).click();
    await expect(personal.getByRole('button', { name: 'West orders' })).toBeVisible();
    const comparison = reader.getByTestId('reading-analysis');
    await comparison.getByRole('button', { name: /固定本页对照|Pin page/ }).click();
    await comparison.getByLabel(/对照页内查找|Reference page search/).fill('325');
    await comparison
      .getByTestId('reference-page')
      .getByRole('button')
      .filter({ hasText: /325.*West/ })
      .click();
    await input.fill(key);
    await expect(result).toHaveCount(0);
    await run.click();
    await expect(result).toContainText('North', { timeout: 30000 });
    expect(starts).toBe(2);
    await expect(result).not.toContainText('West');
    await expect(comparison).toContainText('West');
    await expect(comparison).toContainText('North');
    await expect(
      comparison.getByTestId('reference-page').getByRole('button', { pressed: true }),
    ).toContainText('325');
    await comparison
      .getByTestId('current-page')
      .getByRole('button')
      .filter({ hasText: /285.*North/ })
      .click();
    await expect(comparison.getByRole('status')).toContainText('-40');
    await comparison.screenshot({ path: info.outputPath('compare.png') });
    await comparison.getByRole('button', { name: /定位到当前报表|Locate in report/ }).click();
    await expect(
      result
        .locator(automatic ? '[data-physical="Y2"]' : '[data-physical="B1"]')
        .filter({ hasText: '285' }),
    ).toBeInViewport();
    await comparison.getByRole('button', { name: /取消对照|Unpin/ }).click();
    await expect(comparison).not.toContainText('West');
    await comparison.getByRole('button', { name: /继续分析|Analyze results/ }).click();
    await personal.getByRole('button', { name: 'West orders' }).click();
    await expect(input).toHaveValue(code);
    await expect(result).toHaveCount(0);
    await input.fill(key);
    await expect(result).toContainText('North');
    await reader.screenshot({ path: info.outputPath('results.png') });
    const queued = page.waitForResponse(
      (r) => r.url().includes('/exports?format=xlsx') && r.request().method() === 'POST',
    );
    await result.getByRole('button', { name: /XLSX/ }).click();
    const accepted = await queued;
    expect(accepted.status()).toBe(202);
    const task = (await accepted.json()).data;
    await expect(reader.getByRole('link', { name: /查看我的任务|View tasks/ })).toBeVisible();
    const ready = reader.getByTestId('reader-download');
    await expect(ready).toBeVisible({ timeout: 30000 });
    const download = page.waitForEvent('download');
    await ready.click();
    const xlsx = await import('xlsx');
    const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
    const cells = book.SheetNames.map((name) => xlsx.utils.sheet_to_csv(book.Sheets[name])).join(
      ' ',
    );
    expect(cells).toContain('North');
    expect(cells).not.toContain('West');
    expect(cells).toContain('285');
    const diagnostics = reader.getByTestId('download-diagnostics');
    await diagnostics.getByRole('button').click();
    await expect(diagnostics).toContainText(task.jobId);
    await expect(diagnostics).toContainText(/文件连接等待|Artifact connection/);
    await expect(diagnostics).toContainText(/权限复验|Access recheck/);
    await expect(diagnostics).toContainText(/客户端核验|Client verification/);
    await expect(diagnostics).not.toContainText(key);
    await expect(diagnostics).not.toContainText('North');
    const replay = page.waitForEvent('download');
    await ready.click();
    expect(readFileSync(await (await replay).path())).toEqual(
      readFileSync(await (await download).path()),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => reader.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    const detail = reader.getByTestId('readable-detail');
    await expect(detail).toContainText('North');
    await expect(detail).not.toContainText('West');
    await expect.poll(() => detail.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    await detail.screenshot({ path: info.outputPath('detail.png') });
    await reader.getByRole('button', { name: /纸面排版|Paper layout/ }).click();
    const viewport = reader.getByTestId('paper-viewport');
    const fits = () => viewport.evaluate((n) => n.scrollWidth <= n.clientWidth + 1);
    await expect.poll(fits).toBe(true);
    await reader.getByRole('button', { name: /原始大小|Actual size/ }).click();
    await expect.poll(fits).toBe(false);
    await reader.getByRole('button', { name: /^放大$|^Zoom in$/ }).click();
    await expect(reader.getByTestId('sealed-preview')).toContainText('110%');
    await reader.getByRole('button', { name: /^缩小$|^Zoom out$/ }).click();
    await expect(reader.getByTestId('sealed-preview')).toContainText('100%');
    await reader.getByRole('button', { name: /适应宽度|Fit width/ }).click();
    await expect.poll(fits).toBe(true);
    await viewport.screenshot({ path: info.outputPath('paper-fit.png') });
    await page.screenshot({ path: info.outputPath('reader-mobile.png') });
    await diagnostics.screenshot({ path: info.outputPath('timing.png') });
    const revoked = await request.post('/api/report-runs/' + task.runId + '/revoke');
    expect(revoked.ok()).toBeTruthy();
    const unavailable = await request.get('/api/report-artifacts/' + task.jobId + '/content');
    expect(unavailable.status()).toBe(410);
    expect(unavailable.headers()['server-timing']).toBeUndefined();
    await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
    await expect(center.getByRole('searchbox')).toHaveValue(code);
    await expect(
      center.getByTestId('center-shortcuts').getByRole('button', { name: /查看报表|Reports/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(link).toBeVisible();
    await center.getByRole('link', { name: /导出文件|Exports/ }).click();
    await expect(center.getByLabel(/任务分类|Task category/)).toHaveValue('exports');
  };

export const checkD05D06QuickModeFromOrdersTo =
  (mode: string): Scenario =>
  async ({ page, request, browser }, info) => {
    test.setTimeout(165000);
    const reader = await actor(
      page,
      browser,
      ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
      'all',
      false,
    );
    const tag = id(),
      tab = reader.page,
      client = tab.request;
    try {
      const other = await provisionOwnedTenantUser(page, tag, [reader.roleCode]);
      const code = await exploreOrders(request);
      await regionView(page, code, code, true);
      const result = page.getByTestId('explore-result');
      for (const amount of ['40', '50', '90']) await expect(result).toContainText(amount);
      await result.screenshot({ path: info.outputPath('totals.png') });
      await command(
        page,
        mode === 'grid' ? /生成自由表格|Create CellGrid/ : /生成区块报表|Create Block/,
      ).click();
      await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
      await page
        .getByRole('link', { name: /选择分享对象|Choose readers/ })
        .click({ timeout: 25000 });
      await page.waitForURL('**/report-designer/*#publish');
      const pid = new URL(page.url()).pathname.split('/').pop()!;
      const api = '/api/report-publications/' + pid;
      const panel = page.getByTestId('publication');
      const kind = panel.getByLabel(/分享对象|Share with/);
      const publish = panel.getByRole('button', { name: /发布当前版本|Publish revision/ });
      await expect(kind).toBeVisible({ timeout: 30000 });
      const simulate = panel.getByTestId('simulate-reader');
      const pick = async (target: typeof panel, keyword: string) => {
        await target.getByRole('searchbox').fill(keyword);
        await target
          .locator('label')
          .filter({ hasText: keyword })
          .getByRole('checkbox')
          .check({ timeout: 15000 });
      };
      await kind.selectOption('user');
      await expect(publish).toBeDisabled();
      await pick(panel.getByTestId('share-target'), reader.roleCode);
      await panel.getByRole('button', { name: /模拟读者|Simulate reader/ }).click();
      const check = async (key: string, allow: boolean) => {
        await pick(simulate, key);
        await simulate.getByRole('button', { name: /检查权限|Check access/ }).click();
        const state = simulate.getByRole('status');
        await expect(state).toContainText(
          allow ? /阅读 · 允许|View · Allowed/ : /阅读 · 拒绝|View · Denied/,
        );
        await expect(state).toContainText(
          allow ? /导出 · 允许|Export · Allowed/ : /导出 · 拒绝|Export · Denied/,
        );
      };
      await check(tag, false);
      await check(reader.roleCode, true);
      if (mode === 'grid') {
        const create = (name: string, data: Record<string, unknown>) =>
          post(request, '/api/dynamic/' + name + '/create', data);
        const root = await create('org_department', { org_dept_code: tag, org_dept_name: tag });
        const dept = await create('org_department', {
          org_dept_code: tag + 's',
          org_dept_name: 'Sub',
          org_dept_parent_id: root.pid,
        });
        const pos = await create('org_position', {
          org_pos_code: tag,
          org_pos_name: tag,
          org_pos_level: '1',
          org_pos_dept_id: dept.pid,
        });
        await create('org_employee', {
          org_emp_code: tag,
          org_emp_name: 'Reader',
          org_emp_dept_id: dept.pid,
          org_emp_position_id: pos.pid,
          org_emp_status: 'active',
          org_emp_type: 'human',
          org_emp_member_id: reader.memberPid,
          org_emp_user_id: reader.userPid,
        });
        for (const k of ['department', 'department_tree']) {
          await kind.selectOption(k);
          await expect(simulate.getByRole('status')).toHaveCount(0);
          await panel.getByTestId('share-target').getByRole('searchbox').fill(tag);
          await panel
            .getByTestId('share-target')
            .locator('label')
            .filter({ hasText: tag, hasNotText: 'Sub' })
            .getByRole('checkbox')
            .check();
          await check(reader.roleCode, k === 'department_tree');
        }
      }
      await simulate.screenshot({ path: info.outputPath('simulation.png') });
      const data = { user: other.userPid, revision: 1, role: '@user:' + reader.userPid };
      expect((await client.post(api + '/simulate', { data })).status()).toBe(403);
      expect(
        (await request.post(api + '/simulate', { data: { ...data, revision: 99 } })).status(),
      ).toBe(412);
      expect(
        (await request.post(api + '/simulate', { data: { ...data, role: '@user:' } })).status(),
      ).toBe(422);
      await publish.click();
      await expect(panel).toContainText('#1', { timeout: 15000 });
      await page.reload();
      await expect(page.getByTestId('publication').getByLabel(/分享对象|Share with/)).toHaveValue(
        mode === 'grid' ? 'department_tree' : 'user',
        { timeout: 30000 },
      );
      const peer = await openAsRole(browser, other.email, other.password, 'zh-CN');
      try {
        const library = await peer.page.request.get('/api/report-library?pid=' + pid);
        expect((await library.json()).data).toEqual([]);
        expect((await peer.page.request.get('/api/report-library/embed?pid=' + pid)).status()).toBe(
          403,
        );
        await peer.page.goto('/home?workspace=analysis#quick');
        await expect(peer.page.getByRole('link', { name: /快速制表|Quick report/ })).toHaveCount(0);
      } finally {
        await peer.context.close();
      }
      await tab.goto('/reports/view/' + pid);
      const run = await sealBlock(tab);
      for (const amount of ['40', '50', '90'])
        await expect(tab.getByTestId('sealed-preview')).toContainText(amount);
      const file = await client.post('/api/report-runs/' + run.runId + '/exports?format=pdf', {
        headers: { 'Idempotency-Key': id() },
      });
      const job = (await file.json()).data.jobId;
      await expect
        .poll(async () => (await jobStatus(client, '/api/report-jobs/' + job)).state, {
          timeout: 20000,
        })
        .toBe('SUCCEEDED');
      const url = '/api/report-artifacts/' + job + '/content';
      expect((await client.get(url)).ok()).toBeTruthy();
      await panel.getByRole('button', { name: /撤回发布|Withdraw release/ }).click();
      await expect(panel).toContainText('#2');
      await expect(tab.getByTestId('reader-shield')).toBeVisible({ timeout: 10000 });
      expect((await client.get(url)).status()).toBe(403);
    } finally {
      await reader.context.close();
    }
  };

export const checkD07D08CertifiedBusinessDataFollowUps: Scenario = async (
  { request, page, browser },
  info,
) => {
  test.setTimeout(185000);
  const { code, area, amount, document, publish } = await anomalyOrders(request, false);
  const endpoint = catalogApi + '/' + code + '/1/certification';
  const url = '/home?workspace=analysis#business';
  const directory = page.getByTestId('business-catalog');
  const card = directory.getByRole('article').filter({ hasText: code });
  await page.goto(url);
  await directory.getByRole('searchbox').fill(document.title, { timeout: 35000 });
  const fields = card.getByRole('button', { name: /查看字段|View fields/ });
  await fields.click();
  await expect(card.locator('.analysis-columns li').first()).toBeVisible();
  await expect(card.getByTestId('catalog-fields')).toContainText(/数值指标|Numeric measures/);
  await expect(card.getByTestId('catalog-fields')).toContainText(/维度|Dimensions/);
  await expect(fields).toHaveAttribute('aria-expanded', 'true');
  await fields.click();
  await expect(card.locator('.analysis-columns')).toHaveCount(0);
  await expect(card).toContainText(/未认证|Uncertified/);
  const trustStatus = card.getByTestId('catalog-trust');
  await expect(trustStatus).toContainText(/未核实数据截至时间|coverage is unverified/);
  const details = card.locator('summary');
  await details.click();
  await card.getByLabel(/业务负责人|Steward/).fill('华北财务' + code);
  await card.getByLabel(/每行代表|One row represents/).fill('一条订单');
  const stamp = new Date(Date.now() - 3 * 3600000);
  await card
    .locator('input[type=datetime-local]')
    .fill(new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  await card.getByLabel(/有效小时数|Valid hours/).fill('1');
  await card.getByRole('button', { name: /校验并认证|Validate and certify/ }).click();
  await expect(card).toContainText(/已过期|Stale/, { timeout: 20000 });
  expect((await request.post(endpoint, { data: { expected: 0, certified: false } })).status()).toBe(
    409,
  );
  await details.click();
  await card.getByLabel(/有效小时数|Valid hours/).fill('24');
  await card.getByRole('button', { name: /校验并认证|Validate and certify/ }).click();
  await expect(card).toContainText(/时效内|Current/);
  await expect(trustStatus).toContainText(/有效至|Valid until/);
  await expect(trustStatus).toContainText(/最近审核|Last review/);
  await expect(trustStatus).toContainText('华北财务' + code);
  await directory.getByRole('searchbox').fill('华北财务' + code);
  await directory.getByRole('combobox').selectOption('certified');
  await card.screenshot({ path: info.outputPath('catalog.png') });
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const list = await denied.page.request.get(catalogApi + '/explore/published', {
      timeout: 20000,
    });
    expect(list.ok()).toBeTruthy();
    expect(await list.text()).not.toContain(code);
    expect(
      (
        await denied.page.request.post(endpoint, { data: { expected: 2, certified: false } })
      ).status(),
    ).toBe(403);
  } finally {
    await denied.context.close();
  }
  await card.getByRole('button', { name: /用此数据制表|Build report/ }).click();
  const suggestion = page.locator(
    `[data-testid="analysis-suggestion"][data-axis="${area}"][data-metric="${amount}"]`,
  );
  await expect(suggestion).toContainText(/区域.*金额/);
  await suggestion.click();
  const grouped = page.getByTestId('explore-result');
  await expect(grouped).toContainText('573');
  await command(page, /轻量分析|Compact analysis/).click();
  await expect(page.getByTestId('field-' + area)).toHaveCount(0);
  await expect(page.getByTestId('quick-answer')).toContainText('573');
  await expect(grouped.locator('tfoot')).toContainText('573');
  await expect(page.getByRole('button', { name: /^保存方案$|^Save plan$/ })).toBeVisible();
  await expect(page.getByLabel(/如何分组|Group by/)).toHaveValue(area);
  await expect(grouped).toContainText('573');
  await page.screenshot({ path: info.outputPath('compact.png') });
  await command(page, /专业设置|Advanced settings/).click();
  const viewport = page.viewportSize();
  if (viewport) {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => {
        const result = await grouped.boundingBox();
        const fields = await page.getByTestId('field-' + area).boundingBox();
        return !!result && !!fields && result.y < fields.y;
      })
      .toBeTruthy();
    await page.setViewportSize(viewport);
  }
  const pivot = page.getByTestId('pivot-shortcuts');
  await pivot.getByRole('button', { name: /批次/ }).click();
  await expect(page.getByTestId('axis-columns')).toContainText('批次');
  await pivot.getByRole('button', { name: /转置结果|Transpose/ }).click();
  await expect(page.getByTestId('axis-columns')).toContainText('区域');
  await expect(grouped).toContainText('573');
  await command(page, /返回方案|Back to plans/).click();
  await directory.getByRole('searchbox').fill(code);
  await card.getByRole('button', { name: /用此数据制表|Build report/ }).click();
  const { ask, run } = anomalyQuestion(page, code);
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  await expect(page.getByTestId('metric-pulse')).toContainText('573');
  await page.getByTestId('shared-input').fill('为什么异常？');
  await page.getByTestId('shared-input').press('Enter');
  await expect(page.getByTestId('guided-question')).toContainText('Central');
  await expect(page.getByTestId('guided-question')).toContainText(/中位数|Median/);
  await page.getByTestId('metric-pulse').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('answer.png') });
  const evidence = page.getByTestId('answer-evidence');
  const end_trace = await beginSegment(page, 'trace');
  await evidence.locator('summary').click();
  await expect(evidence).toContainText('Central = 400');
  await expect(evidence).toContainText('+358');
  await expect(evidence).toContainText(/异常候选|Potential outlier/);
  await expect(evidence).toContainText(code + ' v1');
  await evidence.getByRole('button', { name: /核对来源版本|Verify source revision/ }).click();
  await expect(evidence.getByTestId('source-proof')).toContainText('华北财务' + code);
  await evidence.screenshot({ path: info.outputPath('explain.png') });
  const followPath = '/api/report-portal/follow-up';
  const list = page.waitForResponse(
    (r) => r.url().endsWith(followPath) && r.request().postDataJSON().action === 'LIST',
  );
  await evidence
    .getByRole('button', { name: /核查原始记录|Inspect source records/ })
    .first()
    .click();
  const records = evidence.getByTestId('record-actions');
  await expect(records.locator('tbody tr')).toHaveCount(1);
  await expect(records).toContainText('Central');
  await expect(records).not.toContainText('West');
  const listed = await list;
  await end_trace();
  const { taskData } = await confirmPersonalTask(page, request, listed, 'Central');
  await ask('改成平均值');
  expect((await run('avg')).totals.answer).toBe(95.5);
  await ask('改成最高还是最低');
  await expect(page.getByTestId('ask-confirm')).toHaveCount(0);
  await command(page, /手动指定口径|Specify manually/).click();
  await page.getByTestId('ask-axis').selectOption(area);
  await page.getByTestId('ask-field').selectOption(amount);
  await page.getByTestId('ask-op').selectOption('max');
  expect((await run('max')).totals.answer).toBe(400);
  await page
    .getByTestId('shared-question')
    .locator('summary')
    .filter({ hasText: /最近问数|Recent questions/ })
    .click();
  await page
    .getByTestId('shared-question')
    .getByRole('button', { name: /按区域金额合计/ })
    .click();
  expect((await run('sum')).totals.answer).toBe(573);
  await command(page, /生成区块报表|Create Block/).click();
  const conversion = page.waitForResponse(
    (r) => r.url().endsWith('/api/report-analysis/convert') && !!r.request().postDataJSON().token,
  );
  await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
  const outputPid = (await (await conversion).json()).data.pid;
  await post(request, '/api/report-publications/' + outputPid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const trust = async () =>
    (await (await request.get('/api/report-library?pid=' + outputPid)).json()).data[0];
  expect(await trust()).toMatchObject({ sourceTrust: 'CURRENT' });
  expect((await trust()).dataAsOf).toBeTruthy();
  await expect(page.getByRole('link', { name: /选择分享对象|Choose readers/ })).toBeVisible({
    timeout: 20000,
  });
  await page.goto(exploreUrl);
  await command(page, /浏览业务目录|Browse business data/).click();
  await directory.getByRole('searchbox').fill(code);
  await card.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  await page.goto(url);
  await directory.getByRole('searchbox').fill(code);
  await details.click();
  await card.getByRole('button', { name: /撤销认证|Revoke certification/ }).click();
  await expect(trustStatus).toContainText(/认证已撤销|Certification withdrawn/);
  await expect(card).toContainText(/未认证|Uncertified/);
  await post(request, endpoint, {
    expected: 3,
    certified: true,
    steward: 'Sales',
    grain: 'Order',
    dataAsOf: stamp.toISOString(),
    freshnessHours: 24,
  });
  await publish(1);
  expect((await trust()).sourceTrust).toBe('UNVERIFIED');
  expect((await trust()).dataAsOf).toBeFalsy();
  expect((await request.post(endpoint, { data: { expected: 2, certified: false } })).status()).toBe(
    409,
  );
  // Publishing in another session must invalidate an already visible card.
  await card.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
  await expect(directory.getByRole('alert')).toBeVisible();
  await expect(card).toContainText('v2');
  await expect(page.getByTestId('shared-question')).toHaveCount(0);
  await expect(card).toContainText(/未认证|Uncertified/);
  await post(request, catalogApi, { code, action: 'WITHDRAW', expected: 2 });
  const removed = await request.post(followPath, { data: taskData });
  expect(removed.status()).toBe(410);
  expect(await removed.text()).not.toContain('Central');
  await directory.getByRole('button', { name: /刷新目录|Refresh catalog/ }).click();
  await expect(directory).toContainText(/没有匹配|No accessible/);
};

export const checkD09DrillConfirmOnceReplayAndResolve: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const code = await exploreOrders(request);
  await regionView(page, code, code);
  const rows = page.getByTestId('record-actions');
  await page
    .getByTestId('explore-result')
    .getByRole('button', { name: /^40(\.00)?$/ })
    .first()
    .click();
  await expect(rows.locator('tbody tr')).toHaveCount(2);
  await expect(rows).not.toContainText('South');
  const add = rows.getByRole('button', { name: /发起跟进|Follow up/i }).first();
  page.once('dialog', (d) => d.dismiss());
  await add.click();
  await expect(rows.getByRole('button', { name: /发起跟进|Follow up/i })).toHaveCount(2);
  page.on('dialog', (d) => d.accept());
  const path = '/api/report-portal/follow-up';
  const response = page.waitForResponse((r) => r.url().endsWith(path));
  await add.click();
  const data = (await response).request().postDataJSON();
  const replay = await post(request, path, data);
  expect(replay.filter((r: any) => r._followUp !== 'none')).toHaveLength(1);
  const taskRef = replay.find((r: { _task?: string }) => r._task)._task;
  expect(taskRef).toMatch(/^report-[a-f0-9]{64}$/);
  expect((await request.post(path, { data: { ...data, pid: 'invalid' } })).status()).toBe(403);
  await rows.getByRole('button', { name: /跟进中|Resolve/ }).click();
  await expect(rows).toContainText(/已完成|Completed/);
  await rows.getByRole('button', { name: /刷新跟进|Refresh follow/ }).click();
  await expect(rows).toContainText(/已完成|Completed/);
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const foreign = await denied.page.request.post('/api/report-portal/explore/follow-up', {
      data: { action: 'OPEN', pid: taskRef },
    });
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).not.toContain('North');
    expect(
      (await denied.page.request.post('/api/report-portal/explore/follow-up', { data })).status(),
    ).toBe(403);
  } finally {
    await denied.context.close();
  }
};

export const checkF03ConcurrentExportReplayReturnsOneJob: Scenario = async ({ request }) => {
  const { doc } = await seed(request, request, true);
  const { pid, version } = await save(request, id(), doc);
  const run = await request.post('/api/report-runs', {
    headers: { 'Idempotency-Key': id() },
    data: { pid, revision: version, parameters: {} },
  });
  const sealed = (await run.json()).data;
  expect(sealed.state).toBe('SUCCEEDED');
  const url = '/api/report-runs/' + sealed.runId + '/exports?format=';
  const headers = { 'Idempotency-Key': id() };
  const submit = async () => {
    const response = await request.post(url + 'xlsx', { headers });
    expect(response.status()).toBe(202);
    return (await response.json()).data.jobId;
  };
  const jobs = await Promise.all([submit(), submit(), submit()]);
  expect(new Set(jobs).size).toBe(1);
  expect((await request.post(url + 'pdf', { headers })).status()).toBe(409);
  const { read, download, checksum } = await import('./report-output-c05');
  const job = () => read(request, '/api/report-jobs/' + jobs[0]);
  await expect.poll(async () => (await job()).state, { timeout: 30000 }).toBe('SUCCEEDED');
  expect(await submit()).toBe(jobs[0]);
  const status = await job();
  expect(status.attempts).toBe(1);
  const bytes = await download(request, jobs[0]);
  expect(checksum(bytes)).toBe(status.checksum);
  const xlsx = await import('xlsx');
  const book = xlsx.read(bytes, { type: 'buffer' });
  expect(book.SheetNames).toHaveLength(2);
  const balances = book.SheetNames.flatMap((name) =>
    xlsx.utils
      .sheet_to_json<unknown[]>(book.Sheets[name], { header: 1 })
      .map((row) => row[14])
      .filter((value): value is number => typeof value === 'number'),
  );
  expect(balances).toEqual([75, 40, 198, 15]);
  expect(balances.reduce((sum, value) => sum + value, 0)).toBe(328);
};

export const checkD12TransferWithoutGrantsAndRejectA: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const { cmd } = await publishEntry(request, true);
  const reader = await actor(page, browser, [], 'all', false, false);
  try {
    await page.goto('/home?workspace=analysis#manage');
    const box = page.getByTestId('asset-stewards');
    await box.locator('summary').click({ timeout: 30000 });
    const next = box.getByRole('button', { name: /下一页|Next page/ });
    await next.click();
    await expect(box.getByText(/第 2|Page 2/)).toBeVisible();
    await box.getByLabel(/搜索资产|Find asset/).fill(cmd.pid);
    await box.getByLabel(/选择资产|Select asset/).selectOption(cmd.pid);
    const picker = box.getByTestId('grant-picker');
    await picker.getByRole('searchbox').fill(reader.roleCode);
    await picker
      .locator('label')
      .filter({ hasText: reader.roleCode })
      .getByRole('checkbox')
      .check();
    page.once('dialog', (d) => d.accept());
    const path = '/api/report-portal/stewards';
    const sent = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().method() === 'POST',
    );
    await box.getByRole('button', { name: /转交负责人|Transfer responsibility/ }).click();
    const response = await sent;
    expect(response.status(), await response.text()).toBe(200);
    await expect(box.locator('p').first()).toContainText(reader.roleCode);
    expect((await request.post(path, { data: response.request().postDataJSON() })).status()).toBe(
      409,
    );
    expect((await reader.page.request.get(path)).status()).toBe(403);
    expect((await reader.page.request.get(path + '/mine')).status()).toBe(403);
    const owner = await actor(page, browser, [], 'all', false, true);
    try {
      await post(request, path, { report: cmd.pid, user: owner.userPid, expected: 1 });
      await owner.page.goto('/inbox');
      const notice = owner.page
        .locator('[data-testid^="inbox-row-"]')
        .filter({ hasText: 'Report handover' });
      await expect(notice).toHaveCount(1, { timeout: 20000 });
      await expect(notice).not.toContainText(cmd.pid);
      await notice.locator('[data-testid^="inbox-item-"]').click();
      const list = owner.page.getByTestId('my-responsibilities');
      await expect(list.getByRole('link')).toHaveAttribute('href', '/reports/view/' + cmd.pid);
      await list.screenshot({ path: test.info().outputPath('assigned.png') });
      expect((await owner.page.request.get(path)).status()).toBe(403);
      await post(request, path, { ...response.request().postDataJSON(), expected: 2 });
      expect((await (await owner.page.request.get(path + '/mine')).json()).data.items).toEqual([]);
    } finally {
      await owner.context.close();
    }
  } finally {
    await reader.context.close();
  }
};

export const checkD14D11ReconcileSixTemplatesAfterSwitching: Scenario = async ({
  page,
  request,
}) => {
  test.setTimeout(210000);
  const code = id();
  const modelCode = await physicalSource(
    request,
    'Industry',
    { area: 'string', line: 'string', amount: 'decimal', replacement: 'decimal' },
    [
      { area: 'North', line: 'a', amount: 12.25, replacement: 2 },
      { area: 'North', line: 'b', amount: -3.25, replacement: 3 },
      { area: 'East', line: 'c', amount: 21, replacement: 5 },
      { area: 'East', line: 'd', replacement: 6 },
    ],
    ['amount'],
  );
  const doc = block({ kind: 'model', modelCode }, modelCode + '_area', modelCode + '_amount');
  const ds = doc.datasets[0];
  ds.fields[1].nullable = true;
  ds.fields.push({ id: modelCode + '_line', label: 'Line', type: 'string', nullable: false });
  ds.grain.push(modelCode + '_line');
  const { market: edge, open } = await publishIndustry(page, request, code, doc);
  for (const [domain, total] of Object.entries({
    sales: '30.00',
    purchase: '10.00',
    inventory: '30.00',
    people: '21.00',
    project: '-3.25',
    finance: '30.00',
  })) {
    await edge.getByTestId('industry-' + domain).click();
    await edge.getByRole('button', { name: /核对模板|Verify template/ }).click();
    const proof = edge.getByTestId('template-proof');
    await expect(proof).toContainText(total, { timeout: 12000 });
    await expect(proof).toContainText(/(?:空值|Missing) 1 · (?:负数|Negative) 1/);
  }
  await edge.screenshot({ path: test.info().outputPath('controls.png') });
  await edge.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
  await expect(edge.getByTestId('installed-finance')).toBeVisible();
  const replacement = modelCode + '_replacement';
  ds.fields[1].id = replacement;
  ds.fields[1].nullable = false;
  doc.measures[0].field = replacement;
  doc.layout.blocks[0].columns[1].field = replacement;
  await post(request, catalogApi, {
    code,
    expected: 1,
    action: 'PUBLISH',
    recipe: { document: doc, joins: [] },
  });
  await open();
  await edge.getByRole('button', { name: /从上一版迁入模板|Import previous templates/ }).click();
  const stale = edge.getByTestId('installed-finance');
  await expect(stale.getByRole('alert')).toContainText(modelCode + '_amount');
  await expect(
    stale.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }),
  ).toBeDisabled();
  const end_remap = await beginSegment(page, 'remap');
  await stale.getByRole('button', { name: /重新映射|Remap fields/ }).click();
  await edge.getByLabel(/数值字段|Numeric field/).selectOption(replacement);
  await edge.getByRole('button', { name: /核对模板|Verify template/ }).click();
  await expect(edge.getByTestId('template-proof')).toContainText('16.00');
  await end_remap();
  for (const factor of [1, 2]) {
    const { market } = await industryData(page, request, [
      ['East', 10 * factor],
      ['North', 30 * factor],
    ]);
    for (const [domain, value] of Object.entries({
      sales: 40,
      purchase: 20,
      inventory: 40,
      people: 30,
      project: 10,
      finance: 40,
    })) {
      await market.getByTestId('industry-' + domain).click();
      await market.getByRole('button', { name: /核对模板|Verify template/ }).click();
      await expect(market.getByTestId('template-proof')).toContainText(' ' + value * factor, {
        timeout: 12000,
      });
    }
    if (factor === 1) continue;
    await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
    await market
      .getByTestId('installed-finance')
      .getByRole('button', { name: /创建可编辑副本|Create editable copy/ })
      .click();
    const panel = page.getByTestId('batch-bindings');
    await panel.locator('summary').click();
    const op = panel.locator('select[name=opindicator]');
    await op.selectOption('avg');
    await panel.getByRole('button', { name: /对比两次|Compare live/ }).click();
    const total = panel.locator('tr').filter({ hasText: 'Σ · indicator' });
    await expect(total.locator('td').nth(1)).toHaveText('80');
    await expect(total.locator('td').nth(2)).toHaveText('40');
    await panel.getByRole('button', { name: /确认整批|Apply batch/ }).click();
    await expect(op).toHaveValue('avg');
    await command(page, /^撤销$|^Undo$/).click();
    await expect(op).toHaveValue('sum');
    await command(page, /^重做$|^Redo$/).click();
    await expect(op).toHaveValue('avg');
  }
};
