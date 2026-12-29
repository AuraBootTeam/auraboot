import { beginSegment, ladder } from './report-e08';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  post,
  save,
  preview,
  block,
  actor,
  sequenceFixture,
  catalogApi,
  command,
  exploreOrders,
  regionView,
  reductionFixture,
  entryDatabase,
  periodOrders,
  anomalyOrders,
  confirmPersonalTask,
  anomalyQuestion,
  driftFixture,
} from './report-dataset-support';

export const checkD13CompareSerialAndConcurrentModelPreview: Scenario = async (
  { request, page, browser },
  info,
) => {
  const extended = process.env.REPORT_E08 === '1';
  test.setTimeout(extended ? 900000 : 300000);
  const { measureReportCost } = await import('./report-cost');
  const reader = await actor(page, browser, [], 'all', false, false);
  try {
    const assets: string[] = [];
    for (let i = 0; i < 4; i++) {
      const key = id();
      for (let k = 1; k <= 24; k++)
        await post(request, '/api/dynamic/e2et_order/create', {
          e2et_order_title: key,
          e2et_order_remark: 'Line ' + k,
          e2et_order_amount: k,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
      const doc = block(
        { kind: 'model', modelCode: 'e2et_order' },
        'e2et_order_remark',
        'e2et_order_amount',
      );
      const ds = doc.datasets[0];
      ds.fields.push({ id: 'e2et_order_title', label: 'Key', type: 'string', nullable: false });
      ds.filters = [
        {
          field: 'e2et_order_title',
          operator: 'eq',
          value: { kind: 'literal', value: key },
          missing: 'reject',
        },
      ];
      assets.push((await save(request, id(), doc)).pid);
    }
    if (extended && process.env.REPORT_F123 === '1' && process.env.REPORT_G05 !== '1') {
      const { verifyPages } = await import('./report-cost');
      await verifyPages(request, assets[0], async () => {
        await save(
          request,
          id(),
          block(
            { kind: 'model', modelCode: 'e2et_order' },
            'e2et_order_remark',
            'e2et_order_amount',
          ),
        );
      });
    }
    if (extended && process.env.REPORT_G05 === '1') {
      expect(process.env.REPORT_F123).toBe('1');
      const db = await entryDatabase();
      try {
        const depth = async () =>
          Number(
            (await db.query('select count(*) n from ab_report_job where finished_at is null'))
              .rows[0].n,
          );
        const baseline = await depth();
        await measureReportCost(info, async (measure) =>
          ladder(measure, request, reader.page.request, assets[0]),
        );
        await expect.poll(depth, { timeout: 120000 }).toBeLessThanOrEqual(baseline);
      } finally {
        await db.end();
      }
      return;
    }
    await measureReportCost(info, async (measure) => {
      for (const concurrency of extended ? [1, 2, 4] : [1, 4]) {
        let i = 0;
        await measure(
          'D13-' + concurrency,
          () => request.post(preview(assets[i++ % assets.length]), { data: {} }),
          (data) => {
            expect(data.sources[0].rows).toBe(24);
            expect(Object.values(data.totals)).toContain(300);
          },
          concurrency,
        );
        for (const pid of assets)
          expect((await reader.page.request.post(preview(pid), { data: {} })).status()).toBe(403);
      }
      if (extended) await ladder(measure, request, reader.page.request, assets[0]);
    });
  } finally {
    await reader.context.close();
  }
};

export const checkD11BatchFieldAndExpandedFormulaEdits: Scenario = async ({ page, request }) => {
  const { code } = await sequenceFixture(request, 3);
  const { pid } = await save(request, id(), reductionFixture(code));
  await page.goto('/report-designer/' + pid);
  const panel = page.getByTestId('batch-bindings');
  await panel.locator('summary').click({ timeout: 25000 });
  const field = panel.locator('select[name=fieldamount]');
  const expr = panel.locator('input[name=cellallRows]');
  const original = await expr.inputValue();
  await field.selectOption('seq');
  await expr.fill('=SUM(');
  const trial = panel.getByRole('button', { name: /对比两次|Compare live/ });
  await trial.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expr.fill(original + '+1');
  await trial.click();
  const cell = panel.locator('tr').filter({ hasText: 'allRows' });
  await expect(cell.locator('td').nth(1)).toHaveText(/^3(\.0+)?$/);
  await expect(cell.locator('td').nth(2)).toHaveText(/^7(\.0+)?$/);
  await panel.getByRole('button', { name: /确认整批|Apply batch/ }).click();
  await expect(field).toHaveValue('seq');
  await command(page, /^撤销$|^Undo$/).click();
  await expect(field).toHaveValue('amount');
  await expect(expr).toHaveValue(original);
};

export const checkD12DetectIdleReportsAndSharedVersion: Scenario = async (
  { request, page },
  info,
) => {
  const { doc, code, document, publish } = await driftFixture(request);
  const { pid } = await save(request, id(), doc);
  const asset = async () =>
    (await (await request.get('/api/report-portal/stewards?query=' + pid)).json()).data.find(
      (a: { pid: string }) => a.pid === pid,
    );
  const path = '/api/report-portal/follow-up';
  const data = { dataset: doc.datasets[0], page: 1, action: 'LIST' };
  const records = await post(request, path, data);
  expect(records).toHaveLength(3);
  expect(
    records.map((r: any) => Number(r.e2et_order_amount)).sort((a: number, b: number) => a - b),
  ).toEqual([11, 29, 50]);
  expect((await asset()).idle).toBe(false);
  expect((await asset()).impact).toBeFalsy();
  const db = await entryDatabase();
  try {
    await db.query("update ab_report set created_at=now()-interval '91 days' where pid=$1", [pid]);
  } finally {
    await db.end();
  }
  document.title = code + ' updated';
  await publish(1);
  expect(await asset()).toMatchObject({ idle: true, impact: code });
  expect(
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version,
  ).toBe(1);
  await page.goto('/home?workspace=analysis#manage');
  const assets = page.getByTestId('asset-stewards');
  await assets.locator('summary').click({ timeout: 30000 });
  await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
  await assets.getByLabel(/治理范围|Asset scope/).selectOption('impact');
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  const upgrade = assets.getByTestId('upgrade-binding');
  const end_upgrade = await beginSegment(page, 'upgrade');
  await upgrade.getByRole('button', { name: /核对升级|Review upgrade/ }).click();
  await expect(upgrade).toContainText('v1 → v2');
  await end_upgrade();
  await upgrade.screenshot({ path: info.outputPath('review.png') });
  const binding = async () =>
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version;
  expect(await binding()).toBe(1);
  await upgrade.getByRole('button', { name: /确认升级草稿|Upgrade draft only/ }).click();
  await expect.poll(binding).toBe(2);
  await expect(upgrade).toHaveCount(0);
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  await assets.getByLabel(/治理范围|Asset scope/).selectOption('');
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  await assets.getByRole('button', { name: /刷新资产|Reload assets/ }).click();
  await upgrade.getByRole('button', { name: /核对升级|Review upgrade/ }).click();
  await expect(upgrade.getByRole('alert')).toBeVisible();
  expect(await binding()).toBe(2);
  expect(
    (
      await request.post(path, { data: { ...data, action: 'CREATE', pid: records[0].pid } })
    ).status(),
  ).toBe(410);
};

export const checkModeBlockF02BlockPrivateDraftReturn =
  (mode: string): Scenario =>
  async ({ page, request, browser }, info) => {
    test.setTimeout(165000);
    const code = await exploreOrders(request);
    const grants = [
      'report.analysis.explore',
      'report.analysis.draft',
      'model.e2et_order.read',
      'e2et.order.read',
    ];
    const user = await actor(page, browser, grants, 'all', false, false);
    const other = await actor(page, browser, grants, 'all', false, true);
    const url = '/api/report-analysis/drafts';
    const queue = '/api/report-analysis/reviews';
    const tab = user.page;
    try {
      await regionView(tab, code, code, true);
      const panel = tab.getByTestId('personal-draft');
      await expect(tab.getByTestId('explore-result')).toContainText('40');
      await expect(command(tab, /生成区块报表|Create Block/)).toHaveCount(0);
      await panel.getByRole('combobox').selectOption(mode);
      const saveDraft = panel.getByRole('button', { name: /保存个人草稿|Save private/ });
      const capture = tab.waitForResponse(
        (r) => r.url().endsWith(url) && r.request().method() === 'POST',
      );
      const end_draft = await beginSegment(tab, 'draft');
      await saveDraft.click();
      const saved = await capture;
      expect(saved.status(), await saved.text()).toBe(200);
      const draft = (await saved.json()).data;
      expect(draft).toMatchObject({ status: 'PRIVATE', revision: 1, mode });
      await expect(panel.getByRole('status')).toContainText(draft.title);
      await expect(panel.getByRole('status')).toContainText(/已保存|Saved/);
      await end_draft();
      await panel.screenshot({ path: info.outputPath('private.png') });
      const path = url + '/' + draft.id + '?revision=1';
      expect((await other.page.request.get(path)).status()).toBe(404);
      expect((await request.get(queue + '/' + draft.id + '?revision=1')).status()).toBe(404);
      expect((await tab.request.get(queue)).status()).toBe(403);
      const source = saved.request().postDataJSON().proposal.source;
      expect(
        (
          await tab.request.post('/api/report-definitions', {
            data: { code, title: code, dsl: source },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await tab.request.post('/api/report-analysis/convert', {
            data: { source, target: source },
          })
        ).status(),
      ).toBe(403);
      const back = command(tab, /返回方案|Back to plans/);
      await back.click();
      const shelf = tab.getByTestId('analysis-drafts');
      const open = async () => {
        await shelf.locator('summary').click();
        await shelf
          .locator('div')
          .filter({ hasText: code })
          .getByRole('button', { name: /打开草稿|Open draft/ })
          .click();
        await expect(panel.getByRole('status')).toContainText(/请先运行分析|Run the analysis/);
        await expect(saveDraft).toBeDisabled();
        await command(tab, /运行分析|Run analysis/).click();
        await expect(panel.getByRole('combobox')).toHaveValue(mode);
      };
      await open();
      tab.on('dialog', (d) => d.accept());
      const submit = async () => {
        const chooser = panel.getByTestId('reader-choices');
        await chooser.locator('summary').click();
        await chooser.getByRole('searchbox').fill(other.roleCode);
        const role = chooser.getByRole('checkbox', { name: new RegExp(other.roleCode) });
        if (!(await role.isChecked())) await role.check();
        await expect(chooser.getByTestId('grant-selected')).toContainText(other.roleCode);
        await expect(panel.getByLabel(/期望读者角色|Requested reader role/)).toHaveValue(
          other.roleCode,
        );
        await panel.getByRole('button', { name: /申请发布|Request publication/ }).click();
        await expect(panel).toContainText(/申请已提交|Submitted for review/);
      };
      expect(
        (
          await tab.request.post(url, {
            data: { action: 'SUBMIT', id: draft.id, revision: 1, reader: '*' },
          })
        ).status(),
      ).toBe(422);
      await submit();
      await panel.screenshot({ path: info.outputPath('submitted.png') });
      expect(
        (
          await tab.request.post(url, { data: { action: 'SUBMIT', id: draft.id, revision: 1 } })
        ).status(),
      ).toBe(409);
      await page.goto('/home?workspace=analysis#quick');
      const reviews = page.getByTestId('analysis-reviews');
      await reviews.locator('summary').click({ timeout: 20000 });
      const row = reviews.locator('div').filter({ hasText: code }).last();
      page.once('dialog', (d) => d.accept());
      await row.getByRole('button', { name: /退回修改|Return for changes/ }).click();
      await expect(row).toHaveCount(0);
      await back.click();
      await open();
      await saveDraft.click();
      await expect(panel).toContainText('v4');
      await submit();
      await reviews.getByRole('button', { name: /刷新列表|Reload list/ }).click();
      await row.getByRole('button', { name: /核对申请|Review request/ }).click();
      await expect(reviews.getByTestId('confirm-conversion')).toBeEnabled({ timeout: 15000 });
      await expect(reviews.getByTestId('review-audience')).toContainText(other.roleCode);
      await reviews.screenshot({ path: info.outputPath('review.png') });
      await reviews.getByTestId('confirm-conversion').click();
      await reviews
        .getByRole('link', { name: /选择读者并发布|Choose readers and publish/ })
        .click();
      await page.waitForURL('**/report-designer/*#publish');
      const pid = new URL(page.url()).pathname.split('/').pop()!;
      const pub = '/api/report-publications/' + pid;
      const data = { action: 'PUBLISH', expected: 0, revision: 1, role: other.roleCode };
      expect((await tab.request.post(pub, { data })).status()).toBe(403);
      const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
      expect(doc.layout.kind).toBe(mode === 'grid' ? 'cellGrid' : 'block');
      expect((await request.post(pub, { data: { ...data, role: '*' } })).status()).toBe(409);
      const publish = page.locator('#publish');
      await expect(publish.getByTestId('publication-intent')).toContainText(other.roleCode);
      const role = publish.getByLabel(/可读角色编码|Reader role code/);
      await expect(role).toHaveValue(other.roleCode);
      await expect(role).toBeDisabled();
      await expect(publish.getByRole('button', { name: /模拟读者|Simulate reader/ })).toBeEnabled();
      const published = page.waitForResponse(
        (r) => r.url().endsWith(pub) && r.request().method() === 'POST',
      );
      await publish.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
      expect((await (await published).json()).data.role).toBe(other.roleCode);
      expect((await (await tab.request.get(url)).json()).data[0]).toMatchObject({
        status: 'ACCEPTED',
        reportPid: pid,
      });
      const actions = (
        await (await request.get('/api/permissions/matrix')).json()
      ).data.modules.flatMap((m: { resources: { actions: unknown[] }[] }) =>
        m.resources.flatMap((r) => r.actions),
      );
      const permissionId = actions.find(
        (a: { code: string }) => a.code === 'report.analysis.draft',
      ).permissionId;
      const removal = await request.put('/api/permissions/matrix/' + user.rolePid + '/batch', {
        data: [{ permissionId, granted: false }],
      });
      expect(String((await removal.json()).code)).toBe('0');
      expect((await tab.request.get(url)).status()).toBe(403);
      expect((await tab.request.get('/api/report-analysis/readers')).status()).toBe(403);
    } finally {
      await other.context.close();
      await user.context.close();
    }
  };

export const checkE03ConversionSnapshotRecheckRefusalAndCancellation: Scenario = async (
  { page, request },
  info,
) => {
  const key = await exploreOrders(request);
  await regionView(page, key, key, true);
  const review = page.getByTestId('conversion-review');
  const create = command(page, /生成区块报表|Create Block/);
  const cancel = review.getByRole('button', { name: /取消核对|Cancel review/ });
  const confirm = review.getByTestId('confirm-conversion');
  const url = '/api/report-analysis/convert';
  let writes = 0;
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      (r.url().endsWith('/api/report-definitions') ||
        (r.url().endsWith(url) && r.postDataJSON().token))
    )
      writes++;
  });
  const preview = page.waitForResponse((r) => r.url().endsWith(url));
  const end_conversion = await beginSegment(page, 'conversion');
  await create.click();
  const res = await preview;
  const data = res.request().postDataJSON();
  const { before, after, token } = (await res.json()).data;
  expect(before).toEqual(after);
  expect(before.rows).toHaveLength(2);
  await expect(review).toContainText('90');
  await end_conversion();
  await review.screenshot({ path: info.outputPath('reconcile.png') });
  await cancel.click();
  await expect(review).toHaveCount(0);
  expect(writes).toBe(0);
  const changed = structuredClone(data);
  changed.target.datasets[0].filters = [];
  expect((await request.post(url, { data: changed })).status()).toBe(422);
  await create.click();
  await expect(confirm).toBeEnabled();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: key,
    e2et_order_remark: 'South',
    e2et_order_amount: 8,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
    e2et_order_urgent: false,
  });
  expect((await request.post(url, { data: { ...data, token } })).status()).toBe(409);
  await confirm.click();
  await expect(review.getByRole('alert')).toBeVisible();
  await cancel.click();
  await create.click();
  await expect(confirm).toBeDisabled();
  await expect(review).toContainText(/来源数据已变化|Source changed/);
  await review.screenshot({ path: info.outputPath('stale.png') });
  await cancel.click();
  await command(page, /运行分析|Run analysis/).click();
  await create.click();
  await expect(review).toContainText('98');
  const finalSave = page.waitForRequest((r) => r.url().endsWith(url) && !!r.postDataJSON().token);
  await confirm.click();
  await expect(page.getByRole('link', { name: /选择分享对象|Choose readers/ })).toBeVisible();
  expect((await request.post(url, { data: (await finalSave).postDataJSON() })).status()).toBe(409);
};

export const checkE05CalendarLookupMobileAmountsAndScoped: Scenario = async (
  { page, request },
  info,
) => {
  test.setTimeout(135000);
  const code = id();
  const { current, last, end } = await page.evaluate(() => {
    const day = new Date();
    const month = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    return {
      current: month(day),
      last: month(new Date(day.getFullYear(), day.getMonth() - 1, 1)),
      end: new Date(day.getFullYear(), day.getMonth(), 0).getDate(),
    };
  });
  for (const [month, name, amount] of [
    [current, 'Current', 24],
    [last, 'Previous', 1234567890.12],
  ] as const) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_date: month + '-01',
      e2et_order_remark: name,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const doc = periodOrders(code);
  const { pid } = await save(request, code, doc);
  const publication = '/api/report-publications/' + pid;
  await post(request, publication, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/home?workspace=analysis#all');
  const center = page.getByTestId('analysis-center');
  const end_find = await beginSegment(page, 'find');
  await center.getByRole('searchbox').fill(code, { timeout: 25000 });
  const asset = center.getByTestId('asset-report-' + pid);
  await expect(asset).toContainText(/未认证|Unverified/);
  await center.getByRole('button', { name: /期间与认证|Period and certification/ }).click();
  await center.getByLabel(/业务月份|Business month/).fill(current);
  const trusted = center.getByRole('checkbox', { name: /仅已认证|Certified and current/ });
  await trusted.check();
  await expect(asset).toHaveCount(0);
  await trusted.uncheck();
  await asset.getByRole('link').click();
  const reader = page.getByTestId('reader-query'),
    detail = page.getByTestId('readable-detail');
  await expect(detail).toContainText('Current', { timeout: 30000 });
  await expect(detail).not.toContainText('Previous');
  await end_find();
  const end_query = await beginSegment(page, 'query');
  await command(page, /^上月$|^Last month$/).click();
  await expect(page.getByLabel('订单期间开始')).toHaveValue(last + '-01');
  await expect(page.getByLabel('订单期间结束')).toHaveValue(last + '-' + end);
  await expect(detail).toHaveCount(0);
  await reader.getByRole('button', { name: /^查询$|^Run query$/ }).click();
  await expect(detail).toContainText('Previous', { timeout: 25000 });
  await expect(detail).not.toContainText('Current');
  expect((await detail.innerText()).replaceAll(',', '')).toContain('1234567890.12');
  expect(
    await detail.evaluate((n) =>
      [n, ...n.querySelectorAll('span')].every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  ).toBeTruthy();
  await end_query();
  await page.screenshot({ path: info.outputPath('calendar.png') });
  const end_download = await beginSegment(page, 'download');
  await reader.getByRole('button', { name: /XLSX/ }).click();
  const ready = reader.getByTestId('reader-download');
  await expect(ready).toBeVisible({ timeout: 30000 });
  const download = page.waitForEvent('download');
  await expect(reader.getByTestId('export-timing')).toContainText(/ms/);
  await ready.click();
  await expect(reader.getByTestId('reader-verification')).toContainText(/ms/);
  const xlsx = await import('xlsx');
  expect((await download).suggestedFilename()).toMatch(
    /_v[0-9]+_[0-9]{8}-[0-9]{6}Z_[a-f0-9]{12}\.xlsx$/,
  );
  const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
  const cells = book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n])).join(' ');
  expect(cells).toContain('Previous');
  expect(cells.replaceAll(',', '')).toContain('1234567890.12');
  expect(cells).not.toContain('Current');
  await end_download();
  await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
  await expect(center.getByLabel(/业务月份|Business month/)).toHaveValue(current);
  await expect(center.getByRole('searchbox')).toHaveValue(code);
  await expect(asset.getByRole('link')).toBeFocused();
  await post(request, publication, { action: 'WITHDRAW', expected: 1, revision: 1, role: '*' });
  await expect(asset).toHaveCount(0, { timeout: 20000 });
};

export const checkF05ProcessedAnomalyPersonalFollowUpAnd: Scenario = async (
  { request, page, browser },
  info,
) => {
  test.setTimeout(185000);
  const { code, area, document } = await anomalyOrders(request, true);
  const url = '/home?workspace=analysis#business';
  const directory = page.getByTestId('business-catalog');
  const card = directory.getByRole('article').filter({ hasText: code });
  await page.goto(url);
  await directory.getByRole('searchbox').fill(document.title, { timeout: 35000 });
  await expect(directory.getByRole('status').filter({ hasText: /正在校验|Checking/ })).toHaveCount(
    0,
    {
      timeout: 20000,
    },
  );
  await expect(card).toContainText(/未认证|Uncertified/);
  await card.getByRole('button', { name: /用此数据制表|Build report/ }).click();
  const { ask, run } = anomalyQuestion(page, code);
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  const evidence = page.getByTestId('answer-evidence');
  await evidence.locator('summary').click();
  await expect(evidence).toContainText('Central = 400');
  await expect(evidence).toContainText('+358');
  await expect(evidence).toContainText(/异常候选|Potential outlier/);
  await expect(evidence).toContainText(code + ' v1');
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
  await expect(records.getByTestId('trace-evidence')).toContainText(/可加贡献|Additive/);
  await expect(records.getByTestId('contribution')).toContainText('400 → 0');
  await expect(records.getByTestId('contribution')).toContainText('金额 · 400');
  await expect(records).not.toContainText('West');
  const listed = await list;
  await records.screenshot({ path: info.outputPath('effects.png') });
  const { taskData, payload } = await confirmPersonalTask(page, request, listed, '400 → 0');

  const other = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    expect(
      (
        await other.page.request.post('/api/report-portal/explore/follow-up', { data: taskData })
      ).status(),
    ).toBe(404);
  } finally {
    await other.context.close();
  }
  const path = '/api/field-mask/config';
  const mask = await post(request, path, {
    modelCode: 'e2et_order',
    fieldCode: area,
    maskType: 'FULL',
    enabled: true,
    applyToList: true,
    applyToDetail: true,
    applyToExport: true,
    replacementChar: '*',
  });
  try {
    for (const data of [taskData, listed.request().postDataJSON(), payload]) {
      const refusal = await request.post(followPath, { data });
      expect(refusal.status()).toBe(403);
      expect(await refusal.text()).not.toContain('Central');
    }
  } finally {
    expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
  }
  await post(request, catalogApi, { code, action: 'WITHDRAW', expected: 1 });
  expect((await request.post(followPath, { data: taskData })).status()).toBe(410);
};

export const checkF04FiscalPeriodAndMobileAmountLayout =
  (layout: string): Scenario =>
  async ({ page, request }, info) => {
    test.setTimeout(130000);
    const code = id();
    for (const [month, name, amount] of [
      ['2024-02-29', 'Previous', 1234567890.12],
      ['2024-04-01', 'Current', 24],
    ] as const) {
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_date: month,
        e2et_order_remark: name,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const doc = periodOrders(code);
    if (layout === 'cellGrid') {
      const none = { mode: 'none' };
      const cell = (id: string, row: string, column: string, content: object, left?: string) => ({
        id,
        row,
        column,
        content,
        scope: { left: left ? { mode: 'explicit', cell: left } : none, top: none },
      });
      doc.layout = {
        kind: 'cellGrid',
        dataset: doc.datasets[0].id,
        rows: ['header', 'groups', 'total'].map((id) => ({ id, heightMm: 8 })),
        columns: ['area', 'sales'].map((id) => ({ id, widthMm: 45 })),
        freeze: { rows: 1, columns: 0 },
        repeatHeaderRows: 1,
        merges: [],
        cells: [
          cell('areaLabel', 'header', 'area', { kind: 'text', text: 'Region' }),
          cell('salesLabel', 'header', 'sales', { kind: 'text', text: 'Amount' }),
          cell('areaMember', 'groups', 'area', {
            kind: 'dimension',
            field: 'e2et_order_remark',
            expand: 'down',
            order: 'asc',
          }),
          cell(
            'areaValue',
            'groups',
            'sales',
            { kind: 'measure', measure: doc.measures[0].id },
            'areaMember',
          ),
          cell('allLabel', 'total', 'area', { kind: 'text', text: 'Overall' }),
          cell('allValue', 'total', 'sales', { kind: 'measure', measure: doc.measures[0].id }),
        ],
      };
    }
    const { pid } = await save(request, code, doc);
    const publication = '/api/report-publications/' + pid;
    await post(request, publication, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/home?workspace=analysis#all');
    const center = page.getByTestId('analysis-center');
    await center.getByRole('searchbox').fill(code, { timeout: 25000 });
    const asset = center.getByTestId('asset-report-' + pid);
    await expect(asset).toContainText(/未认证|Unverified/);

    await center.getByRole('button', { name: /期间与认证|Period and certification/ }).click();
    await center.getByLabel(/期间类型|Period type/).selectOption('fiscalQuarter');
    await center.getByLabel(/财年起始月|Fiscal start month/).selectOption('4');
    const date = center.getByLabel(/业务日期|Business date/);
    await date.fill('2024-02-29');
    await center.getByLabel(/业务时区|Business time zone/).selectOption('America/New_York');
    await expect(date).toHaveValue('2024-02-29');
    await expect(center).toContainText('2024-01-01 – 2024-03-31');
    const issued = page.waitForResponse(
      (r) => r.url().endsWith('/api/report-runs') && r.request().method() === 'POST',
    );
    await asset.getByRole('link').click();
    const reader = page.getByTestId('reader-query'),
      detail = page.getByTestId('readable-detail');
    await expect(detail).toContainText('Previous', { timeout: 25000 });
    const deadline = (await (await issued).json()).data.expiresAt;
    const time = reader.getByTestId('sealed-preview').getByTestId('result-expiry');
    await expect(time).toHaveAttribute('datetime', deadline);
    await expect(time).toContainText(/GMT/);
    await expect(reader).not.toContainText(/保留 24 小时|kept for 24 hours/);
    await expect(detail).not.toContainText('Current');
    expect((await detail.innerText()).replaceAll(',', '')).toContain('1234567890.12');
    expect(
      await detail.evaluate((n) =>
        [n, ...n.querySelectorAll('span')].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
    ).toBeTruthy();

    await page.screenshot({ path: info.outputPath('mobile.png') });
    const amount = detail.getByText(/1,?234,?567,?890\.12/).first();
    const rect = await amount.boundingBox();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    await reader.getByRole('button', { name: /XLSX/ }).click();
    const ready = reader.getByTestId('reader-download');
    await expect(ready).toBeVisible({ timeout: 30000 });
    const download = page.waitForEvent('download');
    await expect(reader.getByTestId('export-timing')).toContainText(/ms/);
    await ready.click();
    await expect(reader.getByTestId('reader-verification')).toContainText(/ms/);
    const xlsx = await import('xlsx');
    expect((await download).suggestedFilename()).toMatch(
      /_v[0-9]+_[0-9]{8}-[0-9]{6}Z_[a-f0-9]{12}\.xlsx$/,
    );
    const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
    const cells = book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n])).join(' ');
    expect(cells).toContain('Previous');
    expect(cells.replaceAll(',', '')).toContain('1234567890.12');
    expect(cells).not.toContain('Current');
    await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();

    await expect(date).toHaveValue('2024-02-29');
    await center.getByLabel(/期间类型|Period type/).selectOption('day');
    await date.fill('2025-01-01');
    await asset.getByRole('link').click();
    await expect(page.getByTestId('empty-period')).toBeVisible({ timeout: 30000 });
  };

export const checkF04ChooseTheDateFieldBeforeStarting: Scenario = async ({ page, request }) => {
  const code = id();
  const doc = periodOrders(code);
  doc.parameters.push({ ...doc.parameters[0], id: 'delivery', label: '交付期间', required: false });
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/home?workspace=analysis#all');
  const center = page.getByTestId('analysis-center');
  await center.getByRole('searchbox').fill(code, { timeout: 25000 });
  await center.getByRole('button', { name: /期间与认证|Period and certification/ }).click();
  await center.getByLabel(/业务月份|Business month/).fill('2024-02');
  await center
    .getByTestId('asset-report-' + pid)
    .getByRole('link')
    .click();
  const axis = page.getByLabel(/业务日期字段|Business date field/);
  await expect(axis).toHaveValue('');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('');
  await axis.selectOption('delivery');
  await expect(page.getByLabel('交付期间结束')).toHaveValue('2024-02-29');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('');
  await axis.selectOption('period');
  await expect(page.getByLabel('交付期间结束')).toHaveValue('');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('2024-02-01');
};

export const checkF06RepresentativeCasesInvalidateOnResultRevision: Scenario = async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const { doc, code, publish } = await driftFixture(request);
  doc.parameters = [{ id: 'region', kind: 'text', label: 'Region', required: true, input: 'user' }];
  doc.datasets[0].filters = [
    {
      field: 'e2et_order_remark',
      operator: 'eq',
      value: { kind: 'param', param: 'region' },
      missing: 'reject',
    },
  ];
  const { pid } = await save(request, id(), doc);
  const stale = await save(request, id(), doc);
  await publish(1);
  const url = '/api/report-definitions/upgrade-review';
  const current = async (pid: string) =>
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version;
  const input = {
    pid,
    code,
    target: 2,
    revision: 1,
    cases: [{ region: 'North' }, { region: 'South' }],
  };
  expect((await request.post(url, { data: { ...input, cases: [{}] } })).status()).toBe(422);
  await page.goto('/home?workspace=analysis#manage');
  const assets = page.getByTestId('asset-stewards');
  await assets.locator('summary').click({ timeout: 30000 });
  await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  const review = assets.getByTestId('upgrade-binding');
  const compare = review.getByRole('button', { name: /核对升级|Review upgrade/ });
  await compare.click();
  await review.getByLabel('Region').fill('North');
  await review.getByRole('button', { name: /添加参数组合|Add parameter set/ }).click();
  await review.getByLabel('Region').last().fill('South');
  await compare.click();
  await expect(review.getByTestId('upgrade-result')).toHaveCount(2);
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'North',
    e2et_order_amount: 99,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  const apply = review.getByRole('button', { name: /确认升级草稿|Upgrade draft only/ });
  await apply.click();
  await expect(review.getByRole('alert')).toBeVisible();
  expect(await current(pid)).toBe(1);
  await compare.click();
  const old = await post(request, url, input);
  await apply.click();
  await expect.poll(() => current(pid)).toBe(2);
  expect((await request.post(url, { data: { ...input, confirm: old.proof } })).status()).toBe(409);
  const next = { ...input, pid: stale.pid };
  const proof = (await post(request, url, next)).proof;
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  expect((await request.post(url, { data: { ...next, confirm: proof } })).status()).toBe(409);
  expect(await current(stale.pid)).toBe(1);
};
