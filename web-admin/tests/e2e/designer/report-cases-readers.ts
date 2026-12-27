import { probeIssuedLinks } from './report-tenant-probe';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  seed,
  block,
  actor,
  sequenceFixture,
  jobStatus,
  sealBlock,
  catalogApi,
  adminApi,
  exploreOrders,
  regionView,
  readerBoard,
  publishGroupedOrders,
  sealedLineage,
  reductionFixture,
  sharedChat,
} from './report-dataset-support';

export const checkA04TwoSelfScopedReadersConsumeOne: Scenario = async (
  { page, browser, request },
  info,
) => {
  test.setTimeout(180000);
  const code = id();
  const setup = async (region: string, amount: number) => {
    const user = await actor(
      page,
      browser,
      [
        'model.e2et_order.create',
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'dashboard.read',
      ],
      'self',
      false,
    );
    await post(user.page.request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
    expect(user.permissions).not.toContain('report.definition.manage');
    return user;
  };
  const first = await setup('North', 183),
    second = await setup('South', 272);
  try {
    await regionView(page, code, code);
    await expect(page.getByTestId('explore-result')).toContainText('455');
    await page.getByTestId('prepare-reader').click();
    await page.getByRole('link', { name: /打开生成结果|Open result/ }).click();
    await page.waitForURL('**/report-designer/*');
    const pid = page.url().split('/').pop()!;
    const panel = page.getByTestId('publication');
    await panel.locator(':scope > summary').click({ timeout: 30000 });
    await panel.getByRole('textbox').fill('*');
    await panel.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
    await expect(panel).toContainText('#1', { timeout: 10000 });
    const definition = '/api/report-definitions/' + pid;
    const source = await jobStatus(request, definition);
    const title = 'Draft ' + id();
    const draft = { revision: source.version, title, dsl: { ...source.dsl, title } };
    expect((await request.put(definition, { data: draft })).ok()).toBeTruthy();
    const board = await readerBoard(request, pid);
    const consume = async (member: Page, own: string, amount: number, hidden: string) => {
      await member.goto('/home?workspace=analysis');
      await member.getByTestId('center-views').click({ timeout: 30000 });
      await member.getByRole('searchbox').fill(code);
      const projection = member.waitForResponse((r) => r.url().endsWith('/exploration'), {
        timeout: 25000,
      });
      await member
        .getByTestId('asset-report-' + pid)
        .getByRole('link')
        .click();
      const response = await projection;
      expect(response.ok()).toBeTruthy();
      const data = (await response.json()).data;
      expect(data.groups).toEqual([{ key: [own], values: { m0: amount } }]);
      expect(data.totals).toEqual({ m0: amount });
      expect(JSON.stringify(data)).not.toMatch(
        new RegExp(hidden + '|e2et_order_title|' + code + '|modelCode|filters'),
      );
      const view = member.getByTestId('published-analysis');
      await expect(view).toContainText(own);
      await expect(view).not.toContainText(hidden);
      await view.getByRole('button', { name: /柱状图|^Bar$/ }).click();
      await expect(view.locator('[data-mark]').first()).toHaveAttribute(
        'aria-label',
        new RegExp(own + '.*' + amount),
      );
      await expect(member.getByTestId('publication')).toHaveCount(0);
      await expect(member.getByTestId('prepare-reader')).toHaveCount(0);
      await expect(member.getByRole('heading', { name: new RegExp(code + '.*v1') })).toBeVisible();
      expect((await member.request.get(definition)).status()).toBe(403);
      expect(
        (await member.request.put(definition, { data: { ...draft, revision: 2 } })).status(),
      ).toBe(403);
      expect(
        (
          await member.request.post('/api/report-definitions', {
            data: { code: id(), title, dsl: source.dsl },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await member.request.post('/api/report-definitions/trial', {
            data: { code: id(), dsl: source.dsl, parameters: {} },
          })
        ).status(),
      ).toBe(403);
      return new URL(response.url()).pathname;
    };
    const path = await consume(first.page, 'North', 183, 'South');
    await first.page.screenshot({ path: info.outputPath('reader.png') });
    await consume(second.page, 'South', 272, 'North');
    expect((await second.page.request.get(path)).status()).toBe(404);
    await second.page.goto(board);
    await second.page.getByTestId('screen-open').click();
    const view = second.page.getByTestId('published-analysis');
    await expect(view).toContainText('272', { timeout: 20000 });
    await expect(view).not.toContainText('North');
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    await Promise.all(
      [first.page, second.page].map((p) =>
        expect(p.getByTestId('reader-shield')).toBeVisible({ timeout: 9500 }),
      ),
    );
    expect((await first.page.request.get(path)).ok()).toBeFalsy();
    await first.page.reload();
    await expect(
      first.page.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
  } finally {
    await first.context.close();
    await second.context.close();
  }
};

export const checkA05OpenCellGridSnapshotAndDashboardLose: Scenario = async (
  { page, browser, request },
  info,
) => {
  test.setTimeout(150000);
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'report.export.execute',
    'dashboard.read',
  ];
  const reader = await actor(page, browser, grants, 'all', false);
  const peer = await actor(page, browser, grants, 'all', false);
  try {
    const tab = reader.page,
      client = tab.request;
    const folder = id();
    await post(request, adminApi, { action: 'MOVE', folder, pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: true,
      share: false,
      export: true,
      entry: false,
      schedule: false,
    };
    await post(request, adminApi, policy);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const board = await readerBoard(request, pid);
    const link = '/reports/view/' + pid;
    await tab.goto(link);
    const run = await sealBlock(tab);
    const base = '/api/report-runs/' + run.runId;
    const file = await client.post(base + '/exports?format=pdf', {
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
    const screen = await reader.context.newPage();
    await screen.goto(board);
    await screen.getByTestId('screen-open').click({ timeout: 30000 });
    await expect(screen.getByTestId('screen-report')).toBeVisible({ timeout: 20000 });
    await screen.screenshot({ path: info.outputPath('before.png') });
    const begin = Date.now();
    await post(request, adminApi, { ...policy, revision: 1, subject: peer.roleCode });
    await Promise.all(
      [tab, screen].map((p) =>
        expect(p.getByTestId('reader-shield')).toBeVisible({ timeout: 9500 }),
      ),
    );
    const elapsed = Date.now() - begin;
    expect(elapsed).toBeLessThan(10000);
    info.annotations.push({ type: 'revoke-ms', description: String(elapsed) });
    await expect(tab.getByTestId('report-runtime')).toHaveCount(0);
    await expect(screen.getByTestId('big-screen-mode')).toHaveCount(0);
    await screen.screenshot({ path: info.outputPath('shield.png') });
    for (const path of [url, base + '/access', base + '/pages/1', base + '/print'])
      expect((await client.get(path)).ok()).toBeFalsy();
    await peer.page.goto(link);
    await sealBlock(peer.page);
    await peer.context.setOffline(true);
    await expect(peer.page.getByTestId('reader-shield')).toBeVisible();
    await expect(peer.page.getByTestId('sealed-preview')).toHaveCount(0);
    await post(request, adminApi, { ...policy, revision: 2 });
    await peer.context.setOffline(false);
    await expect(peer.page.getByTestId('reader-shield')).toContainText(/重新打开|Reopen/);
    await expect(peer.page.getByTestId('report-runtime')).toHaveCount(0);
    await peer.page.goto(link);
    await expect(
      peer.page.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
  } finally {
    await reader.context.close();
    await peer.context.close();
  }
};

export const checkF05ReplaysJoinedCleanedAndGroupedOrders: Scenario = async ({ request }) => {
  const code = id(),
    area = 'e2et_order_remark',
    value = 'e2et_order_amount',
    time = 'e2et_order_desc';

  for (const [region, amount] of [
    ['North', 183],
    ['South', 272],
  ] as const) {
    for (const [month, n] of [
      ['2026-03', amount],
      ['2026-02', amount + 50],
    ]) {
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_desc: month,
        e2et_order_amount: n,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      });
    }
  }
  const recipe = await publishGroupedOrders(request, code, area, time, value);
  const shape = await post(request, catalogApi + '/preflight', recipe);
  const sources = await post(request, '/api/report-portal/follow-up', {
    action: 'LIST',
    page: 1,
    dataset: {
      source: { kind: 'shared', code, version: 1 },
      fields: shape.fields,
      grain: shape.grain,
      filters: [
        { field: area, operator: 'eq', value: { kind: 'literal', value: 'North' } },
        { field: time, operator: 'eq', value: { kind: 'literal', value: '2026-03' } },
      ],
      _trace: { field: 'sales', op: 'sum' },
    },
  });
  expect(sources[0]._proof).toMatchObject({ origins: 1, effects: 2, selected: 1 });
  expect(sources[0]._proof.reconciled == null).toBeTruthy();
  expect(sources[0]._proof.stages.map((stage: { kind: string }) => stage.kind)).toEqual([
    'main',
    'join',
    'source',
    'clean',
    'group',
    'scope',
  ]);
  expect(sources[0]._origin).toBe(sources[1]._origin);
  expect(sources).toHaveLength(2);
  for (const row of sources) {
    expect(row).toMatchObject({
      _readOnly: true,
      _total: '183',
      _impact: '183',
      _evidence: 'MARGINAL',
    });
    expect(row).not.toHaveProperty('pid');
  }
};

export const checkP1B01SharedRecipeThroughAgentD04: Scenario = async (
  { request, page, browser },
  info,
) => {
  test.setTimeout(240000);
  const code = id(),
    area = 'e2et_order_remark',
    value = 'e2et_order_amount',
    time = 'e2et_order_desc';
  const create = async (region: string, amount: number) => {
    const u = await actor(
      page,
      browser,
      [
        'model.e2et_order.create',
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'dashboard.read',
      ],
      'self',
      false,
    );
    expect(u.permissions).not.toContain('report.definition.manage');
    for (const [month, n] of [
      ['2026-03', amount],
      ['2026-02', amount + 50],
    ]) {
      await post(u.page.request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_desc: month,
        e2et_order_amount: n,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      });
    }
    return u;
  };
  const north = await create('North', 183),
    south = await create('South', 272);
  try {
    const recipe = await publishGroupedOrders(request, code, area, time, value);
    const { chat, ask } = await sharedChat(page, code);
    await ask.fill('2026年3月按区域销售额排名，取第一名');
    const ranked = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await ask.press('Enter');
    expect((await (await ranked).json()).data.payload.tokens).toBeGreaterThan(0);
    await expect(chat.getByTestId('ask-axis')).toHaveValue(area);
    await expect(chat.getByTestId('ask-op')).toHaveValue('sum');
    await expect(chat.getByTestId('ask-field')).toHaveValue('sales');
    await expect(chat.getByTestId('ask-from')).toHaveValue('2026-03-01');
    await expect(chat.getByTestId('ask-until')).toHaveValue('2026-04-01');
    await expect(chat.getByTestId('ask-sort')).toHaveValue('desc');
    await expect(chat.getByTestId('ask-top')).toHaveValue('1');
    await ask.fill('按区域看看情况');
    await ask.press('Enter');
    await chat
      .getByRole('button', { name: /手动指定口径|Specify manually/ })
      .click({ timeout: 35000 });
    await expect(chat.getByTestId('ask-confirm')).toBeDisabled();
    await ask.fill('2026年3月各区域的订单数');
    const turn = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await ask.press('Enter');
    const suggestion = await (await turn).json();
    expect(suggestion.data.payload.tokens).toBeGreaterThan(0);
    await expect(chat.getByTestId('ask-axis')).toHaveValue(area);
    await expect(chat.getByTestId('ask-op')).toHaveValue('count');
    await expect(chat.getByTestId('ask-from')).toHaveValue('2026-03-01');
    await chat.getByTestId('ask-op').selectOption('sum');
    await chat.getByTestId('ask-field').selectOption('sales');
    await expect(chat.getByTestId('ask-until')).toHaveValue('2026-04-01');
    await chat.getByTestId('ask-sort').selectOption('desc');
    await chat.getByTestId('ask-top').fill('1');
    await chat.getByTestId('shared-review').screenshot({ path: info.outputPath('review.png') });
    const executed = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await chat.getByTestId('ask-confirm').click();
    const response = await executed,
      params = response.request().postDataJSON().params;
    expect(response.ok(), (await response.text()).slice(0, 280)).toBeTruthy();
    const answer = (await response.json()).data.payload;
    expect(answer.digest).toBeTruthy();
    expect(answer.analysisOrder).toEqual(params.sharedPlan.analysisOrder);
    expect(answer.analysisOrder).toMatchObject({ top: 1, direction: 'desc', measure: 'answer' });
    expect(answer.source).toEqual({ kind: 'shared', code, version: 1 });
    expect(answer.totals.answer).toBe(455);
    expect(answer.totals.sampleCount).toBe(2);
    expect(
      answer.groups
        .map((g: { key: string[]; values: { answer: number } }) => [g.key[0], g.values.answer])
        .sort(),
    ).toEqual([['South', 272]]);
    await expect(chat.getByTestId('explore-result')).toContainText('455');
    const axis = chat.getByTestId('axis-rows');
    await expect(axis).toBeVisible();
    // In the assistant rail, the axis needs room for a label and a removable field.
    expect((await axis.boundingBox())!.width).toBeGreaterThan(180);
    const trial = page.waitForResponse((r) => r.url().endsWith('/report-definitions/trial'));
    await chat.getByRole('button', { name: /运行分析|Run analysis/ }).click();
    const pivot = (await (await trial).json()).data;
    expect(pivot.groups).toEqual(answer.groups);
    expect(pivot.totals).toEqual(answer.totals);
    const table = chat.getByTestId('explore-result').getByRole('table');
    await expect(table).toContainText('South');
    await expect(table).not.toContainText('North');
    await chat.getByRole('button', { name: /生成个人看板|Create dashboard/ }).click();
    const href = await chat
      .getByRole('link', { name: /打开生成结果|Open result/ })
      .getAttribute('href', { timeout: 15000 });
    const board = await page.context().newPage();
    await board.goto(href!);
    const result = board.getByTestId('explore-result');
    await expect(result).toContainText('455', { timeout: 30000 });
    await expect(result.getByRole('table')).toContainText('272');
    await expect(result.getByRole('table')).not.toContainText('North');
    await board.close();
    const published: string[] = [];
    for (const label of [
      /发布只读分析|Publish read-only/,
      /生成区块报表|Create Block/,
      /生成自由表格|Create CellGrid/,
    ]) {
      const readerOnly = label.source.includes('Publish read-only');
      const created = page.waitForResponse(
        (r) =>
          r.request().method() === 'POST' &&
          (readerOnly
            ? r.url().endsWith('/report-definitions')
            : r.url().endsWith('/report-analysis/convert') && !!r.request().postDataJSON().token),
      );
      await chat.getByRole('button', { name: label }).click();
      if (!readerOnly) await chat.getByTestId('confirm-conversion').click();
      const saved = await created;
      const input = saved.request().postDataJSON()[readerOnly ? 'dsl' : 'target'];
      expect(input.datasets[0]).toEqual(params.sharedPlan.datasets[0]);
      expect(input.measures).toEqual(params.sharedPlan.measures);
      if (!input.readerView) {
        expect(input.analysisOrder).toMatchObject({ top: 1, direction: 'desc', measure: 'answer' });
        const paper = await post(request, '/api/report-definitions/paper', {
          trial: { code, dsl: input, parameters: {} },
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        });
        const raw = paper.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
          p.lines.flatMap((l) => l.boxes.map((b) => String(b.raw))),
        );
        expect(raw).toEqual(expect.arrayContaining(['South', '272', '455']));
        expect(raw).not.toContain('North');
        expect(raw).not.toContain('183');
      }
      const pid = (await saved.json()).data.pid;
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        expected: 0,
        revision: 1,
        role: '*',
      });
      published.push(pid);
    }
    for (const pid of published.slice(1)) {
      const response = await request.post('/api/report-schedules/runtime', {
        headers: { 'Idempotency-Key': id() },
        data: {
          input: { pid, revision: 1, publication: 1, parameters: {} },
          zone: 'UTC',
          format: 'xlsx',
          firstAt: new Date().toISOString(),
        },
      });
      expect(response.ok(), (await response.text()).slice(0, 220)).toBeTruthy();
      const subscription = (await response.json()).data;
      const job = async () =>
        (await (await request.get('/api/report-runs?pid=' + pid)).json()).data.find(
          (run: { subscriptionId: string }) => run.subscriptionId === subscription,
        );
      await expect.poll(async () => (await job())?.state, { timeout: 45000 }).toBe('SUCCEEDED');
      const file = await request.get('/api/report-artifacts/' + (await job()).jobId + '/content');
      expect(file.ok()).toBeTruthy();
      const XLSX = await import('xlsx');
      const book = XLSX.read(await file.body(), { type: 'buffer' });
      const rows = book.SheetNames.map((name) => XLSX.utils.sheet_to_csv(book.Sheets[name])).join(
        '\n',
      );
      for (const expected of ['South', '455', '272']) expect(rows).toContain(expected);
      for (const hidden of ['North', '183', '322', '233']) expect(rows).not.toContain(hidden);
    }
    await ask.fill('只看片区=North');
    await ask.press('Enter');
    await expect(chat.getByTestId('ask-top')).toHaveValue('1');
    await expect(chat.getByTestId('ask-from')).toHaveValue('2026-03-01');
    const follow = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await chat.getByTestId('ask-confirm').click();
    expect((await (await follow).json()).data.payload.totals.answer).toBe(183);
    await ask.fill('为什么下降');
    await ask.press('Enter');
    await expect(chat.getByTestId('ask-confirm')).toHaveCount(0);
    await expect(chat.getByTestId('shared-question').getByRole('alert')).toBeVisible();
    await ask.fill('清除筛选');
    await ask.press('Enter');
    const cleared = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await chat.getByTestId('ask-confirm').click();
    expect((await (await cleared).json()).data.payload.totals.answer).toBe(455);
    const runs: { api: APIRequestContext; run: string; isView: boolean }[] = [];
    for (const [user, own, hidden] of [
      [north, '183', '272'],
      [south, '272', '183'],
    ] as const) {
      const tab = user.page,
        api = tab.request;
      const denied = await api.post('/api/aurabot/v2/skill/execute', {
        data: { skillName: 'chat-bi', params, idempotencyKey: randomUUID() },
      });
      expect(denied.status()).toBe(403);
      for (const [i, pid] of published.entries()) {
        await tab.goto('/reports/view/' + pid);
        if (i === 0) {
          const view = tab.getByTestId('published-analysis');
          await expect(view).toContainText(own, { timeout: 30000 });
          await expect(view).not.toContainText(hidden);
          const verified = tab.waitForResponse((r) => r.url().endsWith('/skill/execute'));
          await view.getByTestId('verify-reader').click();
          const receipt = await verified;
          expect(receipt.ok(), (await receipt.text()).slice(0, 220)).toBeTruthy();
          const data = (await receipt.json()).data.payload;
          expect(data.totals.m0).toBe(Number(own));
          expect(data.totals.m1).toBe(1);
          expect(data.groups[0].key).toEqual([own === '183' ? 'North' : 'South']);
          expect(data.groups).toHaveLength(1);
          expect(JSON.stringify(data)).not.toContain('e2et_order');
          runs.push({
            api,
            run: receipt.request().postDataJSON().params.readerRun,
            isView: true,
          });
        } else {
          const job = await sealBlock(tab);
          runs.push({ api, run: job.runId, isView: false });
          const sheet = tab.getByTestId('sealed-preview');
          await expect(sheet).toContainText(own);
          await expect(sheet).not.toContainText(hidden);
          await expect(sheet).toContainText(own === '183' ? 'North' : 'South');
          await expect(sheet.getByText('1', { exact: true }).first()).toBeVisible();
        }
      }
    }
    await probeIssuedLinks(
      page,
      browser,
      runs.map(({ run }) => ({ path: '/api/report-runs/' + run + '/pages/1' })),
    );
    const changed = structuredClone(recipe);
    changed.steps[1].metrics![0].id = 'netSales';
    await post(request, catalogApi, { code, expected: 1, action: 'PUBLISH', recipe: changed });
    const [inspection] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().endsWith(catalogApi + '/' + code + '/2/check'),
        { timeout: 30000 },
      ),
      chat.getByRole('button', { name: /检查新版本|Check version/ }).click(),
    ]);
    expect(inspection.ok()).toBeTruthy();
    await expect(chat.getByText(/(字段已变更|Rebind changed fields).*金额/)).toBeVisible();
    for (const { api, run } of runs) {
      const sealed = await api.get('/api/report-runs/' + run + '/pages/1');
      expect(sealed.ok()).toBeTruthy();
      expect(await sealed.text()).toContain(api === north.page.request ? '183' : '272');
    }
    await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
    for (const { api, run, isView } of runs) {
      expect((await api.get('/api/report-runs/' + run + '/pages/1')).ok()).toBeFalsy();
      if (isView)
        expect(
          (
            await api.post('/api/aurabot/v2/skill/execute', {
              data: {
                skillName: 'chat-bi',
                params: { action: 'shared', readerRun: run },
                idempotencyKey: randomUUID(),
              },
            })
          ).ok(),
        ).toBeFalsy();
    }
    expect(
      (
        await request.post('/api/aurabot/v2/skill/execute', {
          data: { skillName: 'chat-bi', params, idempotencyKey: randomUUID() },
        })
      ).ok(),
    ).toBeFalsy();
    expect(
      (
        await request.post('/api/report-definitions/trial', {
          data: { code, dsl: params.sharedPlan },
        })
      ).ok(),
    ).toBeFalsy();
  } finally {
    await north.context.close();
    await south.context.close();
  }
};

export const checkP1B02SealedBranchReadsScopedCross: Scenario = async ({ page, request }, info) => {
  const code = await exploreOrders(request);
  const region = 'e2et_order_remark',
    amount = 'e2et_order_amount';
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, region, amount);
  document.title = code;
  const ds = document.datasets[0];
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: 'Batch' });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  ds.grain = [amount];
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  const checked = (await (await request.get(catalogApi + '/' + code + '/1/check')).json()).data;
  const doc = structuredClone(document);
  doc.datasets = [
    {
      id: 'orders',
      fields: checked.fields,
      grain: checked.grain,
      orderBy: [],
      filters: [],
      source: { kind: 'shared', code, version: 1 },
    },
  ];
  doc.charts = [{ ...load('charts.block').charts[0], levels: [region], dataset: 'orders' }];
  const ref = (cell: string) => ({
    kind: 'cell',
    cell,
    columnMode: 'relative',
    rowMode: 'relative',
  });
  const dimension = { kind: 'dimension', field: region, expand: 'down', order: 'asc' };
  const grid = (position: number, items: [string, object][]) => ({
    kind: 'cellGrid',
    dataset: 'orders',
    sheet: { name: position ? 'Source' : 'Result', position },
    rows: [{ id: 'r' + position, heightMm: 9 }],
    columns: items.map(([id]) => ({ id: 'col' + id, widthMm: 34 })),
    freeze: { rows: 0, columns: 0 },
    repeatHeaderRows: 0,
    merges: [],
    cells: items.map(([id, content], i) => ({
      id,
      content,
      row: 'r' + position,
      column: 'col' + id,
      style: i ? 'money' : 'note',
      scope: {
        left: i ? { mode: 'explicit', cell: items[0][0] } : { mode: 'none' },
        top: { mode: 'none' },
      },
    })),
  });
  const source = grid(1, [
    ['groupB', dimension],
    ['salesB', { kind: 'measure', measure: 'amount' }],
    ['highB', { kind: 'number', value: '77' }],
    ['lowB', { kind: 'number', value: '77' }],
  ]);
  const result = grid(0, [
    ['groupA', dimension],
    [
      'decision',
      {
        kind: 'formula',
        expr: {
          kind: 'if',
          condition: {
            kind: 'binary',
            op: 'gt',
            left: ref('salesB'),
            right: { kind: 'number', value: '45' },
          },
          then: ref('highB'),
          else: ref('lowB'),
        },
      },
    ],
  ]);
  doc.layout = { ...result, tabs: [{ layout: source, page: doc.page }] };
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const job = await sealBlock(page);
  const graph = await sealedLineage(request, job.runId);
  expect(graph.instances?.truncated).toBe(false);
  const entries = graph.instances!.instances!;
  const decisions = entries.filter((v) => v.target === 'decision');
  expect(decisions).toHaveLength(2);
  const nodes = graph.nodes!;
  function ancestry(target: string) {
    const seen = new Set([nodes.findIndex((v) => v.target === target)]);
    for (const index of seen) for (const next of nodes[index].inputs ?? []) seen.add(next);
    return [...seen].map((i) => nodes[i]);
  }
  for (const target of ['regional', 'decision'])
    expect(ancestry(target)).toContainEqual(expect.objectContaining({ shared: code, version: 1 }));
  expect(ancestry('decision').map((v) => v.target)).toEqual(
    expect.arrayContaining(['highB', 'lowB', 'salesB']),
  );
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  const cells = sealed.locator('[data-source="decision"]');
  await expect(cells).toHaveCount(2);
  for (const [i, v] of decisions.entries()) {
    expect(entries[v.parents![0]]).toMatchObject({ target: 'groupA', row: i + 1 });
    expect(v.reads!.map((j) => entries[j].target)).toEqual(['salesB', i ? 'highB' : 'lowB']);
    expect(v.reads!.map((j) => entries[j].row)).toEqual([i + 1, i + 1]);
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    await expect(cells.nth(i)).toContainText('77');
    await cells.nth(i).click();
    const trail = trace.getByTestId('instance-trail');
    await expect(trail.locator('select')).toHaveValue(String(entries.indexOf(v)));
    for (const address of ['2!C1', '2!D1'])
      await expect(trail.getByTestId('instance-possible')).toContainText(address);
    await expect(trail.getByTestId('instance-reads')).toContainText(i ? '2!C1' : '2!D1');
    await expect(trail.getByTestId('instance-reads')).not.toContainText(i ? '2!D1' : '2!C1');
    await trail.screenshot({ path: info.outputPath('branch-' + i + '.png') });
  }
  await post(request, catalogApi, {
    code,
    expected: 1,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  expect(await sealedLineage(request, job.runId)).toEqual(graph);
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  expect((await request.get('/api/report-runs/' + job.runId + '/lineage')).ok()).toBeFalsy();
};

export const checkP1B02TruncatesOnlyTheProvenanceOf: Scenario = async ({ page, request }, info) => {
  const { code } = await sequenceFixture(request, 130);
  const doc = reductionFixture(code);
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const job = await sealBlock(page);
  const graph = await sealedLineage(request, job.runId);
  expect(graph.instances?.truncated).toBe(true);
  const total = graph.instances!.instances!.find((v) => v.target === 'allRows')!;
  expect(total.truncated).toBe(true);
  expect(total.reads).toHaveLength(128);
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
  const cell = sealed.locator('[data-source="allRows"]');
  await expect(cell).toContainText('130');
  await cell.click();
  const trail = trace.getByTestId('instance-trail');
  await expect(trail.getByRole('status')).toContainText(/上限|limit/);
  await expect(trail.getByText(/此实例的依赖已截断|This instance was truncated/)).toBeVisible();
  await trail.getByRole('status').screenshot({ path: info.outputPath('cap.png') });
};
