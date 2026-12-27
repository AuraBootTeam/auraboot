import { probeIssuedLinks } from './report-tenant-probe';
import { scoreQuestions } from './report-i03';
import { beginSegment } from './report-e08';
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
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
  orderEntry,
  entryApi,
  publishEntry,
  adminApi,
  readerBoard,
  publishGroupedOrders,
  sealedLineage,
  reductionFixture,
  entryDatabase,
  sharedChat,
} from './report-dataset-support';

export const checkC03ThreeReaderSurfacesCause =
  (cause: 'withdraw' | 'folder' | 'model'): Scenario =>
  async ({ page, browser, request }, info) => {
    const rounds = Number(process.env.REPORT_ACCESS_ROUNDS || '10');
    expect([1, 10]).toContain(rounds);
    test.setTimeout(90000 + rounds * 120000);
    const { doc } = await seed(request, request, true);
    const models = ['model.e2et_order.read', 'e2et.order.read'];
    const grants = [...models, 'report.export.execute', 'dashboard.read'];
    const reader = await actor(page, browser, grants, 'all', false);
    const peer = await actor(page, browser, grants, 'all', false);
    const receipts: unknown[] = [];
    const publish = async (target?: string) => {
      const title = id();
      const { pid } = await save(request, title, { ...doc, title });
      const policy = {
        action: 'POLICY',
        folder: id(),
        revision: 0,
        kind: 'role',
        subject: target,
        print: true,
        share: false,
        export: true,
        entry: false,
        schedule: false,
      };
      if (target) {
        await post(request, adminApi, {
          action: 'MOVE',
          folder: policy.folder,
          pid,
          revision: 0,
        });
        await post(request, adminApi, policy);
      }
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      return { pid, title, policy, board: await readerBoard(request, pid) };
    };
    async function surfaces(user: typeof reader) {
      const tab = user.page,
        host = await user.context.newPage(),
        screen = await user.context.newPage();
      return {
        tab,
        host,
        screen,
        async open({ pid, title, board }: Awaited<ReturnType<typeof publish>>) {
          const [run] = await Promise.all([
            (async () => {
              await tab.goto('/reports/view/' + pid);
              return sealBlock(tab);
            })(),
            (async () => {
              // A revoked host can be terminally shielded at the session boundary.
              // Re-enter after a grant and wait for this publication before mounting.
              await host.goto('/report-designer', {
                waitUntil: 'domcontentloaded',
                timeout: 45000,
              });
              await host
                .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
                .fill(title, { timeout: 35000 });
              await expect(host.getByTestId('portal-' + pid)).toBeVisible({ timeout: 35000 });
              await host.evaluate(async (pid) => {
                const sdk = '/report-sdk.js';
                const { mountReport } = await import(sdk);
                const root = document.getElementById('embed-test') ?? document.createElement('div');
                root.id = 'embed-test';
                root.dataset.state = 'loading';
                root.style.cssText = 'position:fixed;inset:0;z-index:9999;background:white';
                document.body.append(root);
                mountReport(root, {
                  pid,
                  parameters: {},
                  onState: (s: string) => {
                    root.dataset.state = s;
                  },
                });
              }, pid);
              const root = host.locator('#embed-test');
              await expect(root).toHaveAttribute('data-state', 'ready', { timeout: 35000 });
              await root.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
              await expect(root.getByTestId('sealed-preview')).toBeVisible({ timeout: 35000 });
            })(),
            (async () => {
              await screen.goto(board);
              await screen.getByTestId('screen-open').click({ timeout: 35000 });
              await expect(screen.getByTestId('screen-report')).toBeVisible({ timeout: 35000 });
            })(),
          ]);
          return run.runId as string;
        },
      };
    }
    try {
      const active = await surfaces(reader),
        control = await surfaces(peer);
      const controlRun = await control.open(await publish());
      const client = active.tab.request;
      const matrix = await request.get('/api/permissions/matrix');
      const actions = (await matrix.json()).data.modules.flatMap(
        (m: { resources: { actions: unknown[] }[] }) => m.resources.flatMap((r) => r.actions),
      );
      const ids = models.map(
        (code) => actions.find((a: { code: string }) => a.code === code).permissionId,
      );
      async function permission(granted: boolean) {
        const res = await request.put('/api/permissions/matrix/' + reader.rolePid + '/batch', {
          data: ids.map((permissionId) => ({ permissionId, granted })),
        });
        expect(String((await res.json()).code)).toBe('0');
      }
      for (let i = 0; i < rounds; i++) {
        if (i && cause === 'model') await permission(true);
        const report = await publish(cause === 'folder' ? reader.roleCode : undefined);
        const run = await active.open(report);
        const base = '/api/report-runs/' + run;
        const file = await client.post(base + '/exports?format=pdf', {
          headers: { 'Idempotency-Key': id() },
        });
        expect(file.ok()).toBeTruthy();
        const job = (await file.json()).data.jobId;
        await expect
          .poll(async () => (await jobStatus(client, '/api/report-jobs/' + job)).state, {
            timeout: 30000,
          })
          .toBe('SUCCEEDED');
        const url = '/api/report-artifacts/' + job + '/content';
        expect((await client.get(url)).ok()).toBeTruthy();
        const jobPath = '/api/report-jobs/' + job;
        const attempts = jobPath + '/attempts';
        for (const path of [base, jobPath, attempts])
          expect((await client.get(path)).ok(), path).toBeTruthy();
        const start = Date.now();
        if (cause === 'withdraw')
          await post(request, '/api/report-publications/' + report.pid, {
            action: 'WITHDRAW',
            expected: 1,
          });
        else if (cause === 'folder')
          await post(request, adminApi, {
            ...report.policy,
            revision: 1,
            subject: peer.roleCode,
          });
        else await permission(false);
        const times = await Promise.all(
          [
            active.tab.getByTestId('reader-shield'),
            active.host.locator('#embed-test[data-state="unavailable"]'),
            active.screen.getByTestId('reader-shield'),
          ].map(async (l) => {
            await l.waitFor({ state: 'visible', timeout: 10000 });
            return Date.now() - start;
          }),
        );
        expect(Math.max(...times)).toBeLessThan(10000);
        await expect(active.tab.getByTestId('sealed-preview')).toHaveCount(0);
        await expect(active.host.locator('[data-report-host]')).toHaveCount(0);
        await expect(active.screen.getByTestId('screen-report')).toHaveCount(0);
        for (const path of [
          base,
          jobPath,
          attempts,
          url,
          base + '/access',
          base + '/pages/1',
          base + '/print',
        ]) {
          const response = await client.get(path);
          expect([403, 404, 410], path).toContain(response.status());
        }
        const denied = await client.post(base + '/exports?format=xlsx', {
          headers: { 'Idempotency-Key': id() },
        });
        expect([403, 404, 410], 'new export after revocation').toContain(denied.status());
        await expect(control.tab.getByTestId('sealed-preview')).toBeVisible();
        await expect(
          control.host.locator('#embed-test').getByTestId('sealed-preview'),
        ).toBeVisible();
        await expect(control.screen.getByTestId('screen-report')).toBeVisible();
        expect(
          (await control.tab.request.get('/api/report-runs/' + controlRun + '/access')).ok(),
        ).toBeTruthy();
        info.annotations.push({ type: 'revoke-ms', description: String(Math.max(...times)) });
        receipts.push({ cause, run, readerMs: times[0], embedMs: times[1], screenMs: times[2] });
        writeFileSync(info.outputPath('revoke.json'), JSON.stringify(receipts));
      }
    } finally {
      await peer.context.close();
      await reader.context.close();
    }
  };

export const checkI03RealAgentProjectionTermAndCalendar: Scenario = async (
  { page, request },
  info,
) => {
  test.setTimeout(600000);
  const code = id();
  await publishGroupedOrders(
    request,
    code,
    'e2et_order_remark',
    'e2et_order_desc',
    'e2et_order_amount',
  );
  try {
    const { chat, ask } = await sharedChat(page, code);
    await scoreQuestions(page, chat, ask, info);
  } finally {
    await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
  }
};

export const checkC02CrossYearReviewDistinguishesOriginalOrders: Scenario = async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  const code = id(),
    area = 'e2et_order_remark',
    value = 'e2et_order_amount',
    time = 'e2et_order_desc';
  for (const [month, amount] of [
    ['2025-12', 31],
    ['2025-12', 32],
    ['2026-01', 33],
    ['2026-02', 34],
  ] as const)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: 'North',
      e2et_order_desc: month,
      e2et_order_amount: amount,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, value);
  document.title = code;
  const ds = document.datasets[0];
  ds.fields[0].label = '区域';
  ds.fields.push(
    { id: time, type: 'string', label: '月份', nullable: false },
    { id: 'e2et_order_title', type: 'string', label: '批次', nullable: false },
  );
  ds.grain = [area, time, value];
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const recipe = {
    document,
    joins: [],
    steps: [
      {
        kind: 'group',
        keys: [area, time],
        metrics: [{ id: 'volume', op: 'count', field: value, label: '原始订单笔数' }],
      },
    ],
  };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  try {
    const { chat, ask } = await sharedChat(page, code);
    let executions = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/skill/execute') && r.postDataJSON()?.params?.action === 'shared')
        executions++;
    });
    for (const [metric, field, count] of [
      ['原始订单笔数', 'volume', 3],
      ['加工后行数', '', 2],
    ] as const) {
      await ask.fill('按区域统计2025年12月至2026年1月的' + metric);
      await ask.press('Enter');
      await expect(chat.getByTestId('ask-field')).toHaveValue(field, { timeout: 35000 });
      await expect(chat.getByTestId('ask-op')).toHaveValue(field ? 'sum' : 'count');
      await expect(chat.getByTestId('ask-from')).toHaveValue('2025-12-01');
      await expect(chat.getByTestId('ask-until')).toHaveValue('2026-02-01');
      await expect(chat.getByTestId('ask-scope')).toContainText(metric);
      expect(executions).toBe(field ? 0 : 1);
      const done = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
      await chat.getByTestId('ask-confirm').click();
      const result = (await (await done).json()).data.payload;
      expect(result.source).toEqual({ kind: 'shared', code, version: 1 });
      expect(result.totals.answer).toBe(count);
      expect(result.groups.map((g: { key: string[] }) => g.key)).toEqual([['North']]);
    }
    expect(executions).toBe(2);
  } finally {
    await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
  }
};

export const checkC04RepeatableQueryCostReplay: Scenario = async (
  { page, browser, request },
  info,
) => {
  test.skip(process.env.REPORT_SNAPSHOT_TEST !== '1' || process.env.REPORT_COST_GATE !== '1');
  test.setTimeout(2400000);
  const { measureReportCost } = await import('./report-cost');
  await measureReportCost(info, async (measure) => {
    for (const n of process.env.REPORT_COST_AGENT_ONLY === '1' ? [] : [1, 10, 100]) {
      const { cmd, code } = await publishEntry(request);
      const rows = {
        main: Array.from({ length: n }, (_, k) => ({
          key: 'r' + k,
          values: { e2et_order_remark: 'East' + k, e2et_order_amount: 11 + k },
        })),
      };
      let i = 0;
      await measure(
        'entry-' + n,
        () =>
          request.post(entryApi, {
            timeout: 90000,
            data: {
              ...cmd,
              period: 2030 + i++ + '-01',
              expected: 0,
              action: 'SUBMIT',
              requestId: randomUUID(),
              rows,
            },
          }),
        (data) => expect(data.current.revision).toBe(1),
      );
      const db = await entryDatabase();
      try {
        expect(
          (
            await db.query(
              'select count(*)::int n,sum(e2et_order_amount)::int total from mt_e2et_order where e2et_order_title=$1',
              [code],
            )
          ).rows,
        ).toEqual([{ n: n * i, total: (i * n * (21 + n)) / 2 }]);
      } finally {
        await db.end();
      }
    }
    const user = await actor(page, browser, [], 'all', false);
    try {
      const api = '/api/ai/aurabot/conversations';
      const client = user.context.request;
      await user.page.close();
      const expected: string[] = [];
      expect((await (await client.get(api)).json()).data).toEqual([]);
      for (const n of [1, 10, 50]) {
        while (expected.length < n) {
          const item = await post(client, api, { newConversation: true });
          expected.push(String(item.conversationId));
        }
        await measure(
          'agent-' + n,
          () => client.get(api),
          (data) => {
            expect(
              data.map((x: { conversationId: unknown }) => String(x.conversationId)).sort(),
            ).toEqual([...expected].sort());
            for (const item of data) expect(item.messageCount).toBe(0);
          },
        );
      }
      const peer = (await (await request.get(api)).json()).data;
      for (const row of peer) expect(expected).not.toContain(String(row.conversationId));
    } finally {
      await user.context.close();
    }
  });
};

export const checkP1C05GeneratedChartCapacitiesAndPublished: Scenario = async ({
  page,
  request,
}) => {
  test.setTimeout(420000);
  const { outputs, release, revise } = await import('./report-output-c05');
  const { analysisReport } =
    await import('~/plugins/core-designer/components/report-designer/contract/analysis');
  const { bindAnalysis } =
    await import('~/plugins/core-designer/components/report-designer/contract/analysisBinding');
  const { analysisSpec } = await import('~/framework/smart/charts/analysis-chart');
  const { code: key, cmd } = await publishEntry(request);
  const records = Array.from({ length: 81 }, (_, k) => ({
    label: 'K' + String(k + 1).padStart(3, '0'),
    amount: (10101 + 100 * k) / 100,
  }));
  await post(request, entryApi, {
    ...cmd,
    action: 'SUBMIT',
    expected: 0,
    requestId: randomUUID(),
    rows: {
      main: records.map(({ label, amount }) => ({
        key: label,
        values: { e2et_order_remark: label, e2et_order_amount: amount },
      })),
    },
  });
  for (const [mark, max] of [
    ['pie', 14],
    ['horizontalBar', 27],
    ['line', 80],
  ] as const) {
    const generate = (limit: number) => {
      const query = {
        type: 'aggregate' as const,
        modelCode: 'e2et_order',
        dimensions: ['e2et_order_remark'],
        metrics: [{ field: 'e2et_order_amount', aggregation: 'sum' as const, alias: 'gross' }],
        orderBy: [{ field: 'gross', direction: 'asc' as const }],
        filters: [{ field: 'e2et_order_title', operator: 'eq' as const, value: key }],
        limit,
      };
      return analysisReport(
        bindAnalysis(query, ['e2et_order_remark', 'gross'])!,
        { e2et_order_remark: 'Key', gross: 'Gross' },
        'Orders ' + limit,
        'block',
        analysisSpec(query, mark),
        'No.',
        '',
      );
    };
    const invalid = generate(max);
    invalid.page.requireCharts = true;
    const source = invalid.datasets[0].source;
    if (source.kind !== 'analysis') throw new Error('Missing analysis source');
    source.query.limit = max + 1;
    const rejected = await save(request, id(), invalid);
    const pub = '/api/report-publications/' + rejected.pid;
    const denied = await request.post(pub, {
      data: { action: 'PUBLISH', expected: 0, revision: 1, role: '*' },
    });
    expect(denied.status()).toBe(422);
    expect(await denied.text()).toContain('CHART_CAPACITY');
    expect((await (await request.get(pub)).json()).data).toHaveLength(0);
    const initial = generate(max);
    initial.page.requireCharts = true;
    const { pid } = await save(request, id(), initial);
    for (const revision of [1, 2]) {
      const limit = max + revision - 1;
      if (revision === 2) await revise(request, pid, generate(limit));
      await release(request, pid, revision);
      await page.goto('/reports/view/' + pid);
      // The default rendering inserts a full chart above the history disclosure.
      await expect(page.getByTestId('reader-query').getByTestId('sealed-preview')).toBeVisible({
        timeout: 30000,
      });
      const run = await sealBlock(page);
      const check = page.getByTestId('sealed-preview').getByTestId('output-check');
      await expect(check).toContainText(
        revision === 1 ? /静态图片|print image/ : /容量|超限|上限|capacity/i,
      );
      const { result, excel, document } = await outputs(page, run, mark + limit);
      for (const [kind, pages] of Object.entries(result)) {
        const matches = [...pages.join('\n').matchAll(/(K\d{3})[\s,]+(\d+\.\d+)/g)];
        expect(
          matches.map((m) => [m[1], Math.round(Number(m[2]) * 100)]),
          kind + mark + limit,
        ).toEqual(records.slice(0, limit).map((r) => [r.label, Math.round(r.amount * 100)]));
      }
      expect(excel.includes(Buffer.from('xl/media/'))).toBe(revision === 1);
      expect(document.includes(Buffer.from('/Subtype /Image'))).toBe(revision === 1);
    }
  }
};

export const checkP1C05CrossExpansionNestedOrdersConsecutive: Scenario = async ({
  request,
  page,
  browser,
}) => {
  test.setTimeout(270000);
  const { outputs, release, revise, read, pdf } = await import('./report-output-c05');
  const { doc, key } = await seed(request, request, true);
  doc.page.maxDataRows = 6;
  doc.page.subtotalSource = 'balance';
  for (const cell of doc.layout.cells)
    if (['paidLine', 'balance', 'receiptsSum'].includes(cell.id))
      cell.format = { kind: 'number', scale: 2 };
  const add = async (n: number) =>
    post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receiptsQ' + String(n).padStart(2, '0'),
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S01',
      e2et_order_amount: n / 100,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
  for (let i = 1; i <= 8; i++) await add(i);
  const { pid } = await save(request, id(), doc);
  let original: string[] = [];
  let history = '';
  for (const revision of [1, 2]) {
    const n = revision === 1 ? 8 : 9;
    if (revision === 2) {
      await add(n);
      doc.page.maxDataRows = 5;
      doc.title = 'Release two';
      await revise(request, pid, doc);
    }
    await release(request, pid, revision);
    await page.goto('/reports/view/' + pid);
    const run = await sealBlock(page);
    expect(run.revision).toBe(revision);
    expect(run.pages).toBeGreaterThan(3);
    const { result, root } = await outputs(page, run, 'cross' + revision);
    const expected = Array.from({ length: n }, (_, k) => 'Q' + String(k + 1).padStart(2, '0'));
    const balances = [7500 - (n * (n + 1)) / 2, 4000, 19800, 1500];
    let running = 0;
    const observed: number[] = [];
    for (let i = 1; i <= run.pages; i++) {
      const p = (await read(request, root + '/pages/' + i)).pages[0];
      const amounts = p.lines.flatMap((l: { boxes: { id: string; raw: string }[] }) =>
        l.boxes.filter((b) => b.id === 'balance').map((b) => Math.round(Number(b.raw) * 100)),
      );
      observed.push(...amounts);
      const subtotal = amounts.reduce((a: number, b: number) => a + b, 0);
      expect([p.brought, p.subtotal, p.cumulative].map((v) => Math.round(Number(v) * 100))).toEqual(
        [running, subtotal, running + subtotal],
      );
      for (const [kind, pages] of Object.entries(result)) {
        const totals = pages[i - 1].match(/承前\s*([\d.]+)\s*本页\s*([\d.]+)\s*累计\s*([\d.]+)/);
        expect(
          totals?.slice(1).map((s) => Math.round(Number(s) * 100)),
          kind + ' totals page ' + i,
        ).toEqual([running, subtotal, running + subtotal]);
      }
      running += subtotal;
    }
    expect(observed).toEqual(balances);
    for (const [kind, pages] of Object.entries(result)) {
      const text = pages.join('\n');
      expect((text.match(/Q\d\d/g) || []).sort(), kind).toEqual(expected);
      expect((text.match(/P[1-4]\b/g) || []).sort(), kind).toEqual(['P1', 'P2', 'P3', 'P4']);
      const amounts = Array.from(text.matchAll(/(P[1-4]|Q\d{2})[\s,]+(\d+(?:\.\d+)?)/g), (m) => [
        m[1],
        Math.round(Number(m[2]) * 100),
      ]).sort();
      expect(amounts, kind).toEqual([
        ['P1', 10000],
        ['P2', 15000],
        ['P3', 16000],
        ['P4', 27000],
        ...expected.map((label, i) => [label, i + 1]),
      ]);
      const children = Array.from(text.matchAll(/(O\d)\s*·\s*(\d+)/g), (m) => [
        m[1],
        Number(m[2]),
      ]).sort();
      expect(children, kind).toEqual([
        ['O1', 125],
        ['O2', 200],
        ['O3', 200],
        ['O4', 198],
        ['O5', 285],
      ]);
      expect(text, kind).toContain((balances[0] / 100).toFixed(2));
      expect(text, kind).toContain((325 - balances[0] / 100).toFixed(2));
      for (const page of pages)
        for (const month of ['2026-09', '2026-10', '2026-11']) expect(page, kind).toContain(month);
    }
    if (revision === 1) {
      original = result.print;
      history = root;
    } else expect(result.print).not.toEqual(original);
  }
  const repeated = await request.get(history + '/print');
  expect(repeated.status()).toBe(200);
  expect(pdf(await repeated.body())).toEqual(original);
  await probeIssuedLinks(page, browser, [{ path: history + '/print' }]);
  writeFileSync(test.info().outputPath('reprint.pdf'), await repeated.body());
  await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 2 });
  expect([403, 404, 409, 410]).toContain((await request.get(history + '/print')).status());
};

export const checkP1C05NaturalInboxDeliveryAndRetry: Scenario = async ({ request, page }, info) => {
  test.setTimeout(230000);
  const { release, token, read, download, workbook, checksum } =
    await import('./report-output-c05');
  const { doc, key } = await seed(request, request, true);
  doc.page.subtotalSource = 'balance';
  const { pid } = await save(request, id(), doc);
  await release(request, pid, 1);
  const db = await entryDatabase();
  const path = '/api/report-schedules/runtime';
  const jobPath = '/api/report-jobs/';
  const subscriptions: string[] = [];
  const name = 'c05_' + randomUUID().replaceAll('-', '');
  const receipts = [];
  try {
    const now = Date.now();
    const due = new Date(Math.ceil((now + 30000) / 60000) * 60000);
    const input = { pid, revision: 1, publication: 1, parameters: {} };
    const registration = async (timing: object) => {
      const headers = token();
      const data = { input, zone: 'UTC', format: 'xlsx', ...timing };
      const register = async () => {
        const result = await request.post(path, { headers, data });
        expect(result.status(), (await result.text()).slice(0, 240)).toBe(200);
        return (await result.json()).data as string;
      };
      const subscription = await register();
      subscriptions.push(subscription);
      expect(subscription).toMatch(/^[0-9a-f-]{36}$/);
      expect(await register()).toBe(subscription);
      return subscription;
    };
    const scheduled = await registration({
      cron: '0 ' + due.getUTCMinutes() + ' ' + due.getUTCHours() + ' * * *',
    });
    const once = new Date(Date.now() + 9000);
    const retry = await registration({ firstAt: once.toISOString() });
    // Local rpt_* fixtures only. Reject the first artifact commit for this one
    // subscription. All scheduling, checkpointing, retries and writes use real workers.
    await db.query(`
    create function ${name}() returns trigger language plpgsql as $$
    begin raise exception 'test serialization failure' using errcode='40001'; end $$;
    create trigger ${name} before update of artifact on ab_report_job
    for each row when (new.subscription_id='${retry}'::uuid and new.fence=1 and new.state='SUCCEEDED')
    execute function ${name}()`);
    const history = async () => await read(request, '/api/report-runs?pid=' + pid);
    const jobs = async (id: string) =>
      (await history()).filter((v: { subscriptionId: string }) => v.subscriptionId === id);
    expect(await jobs(scheduled)).toEqual([]);
    expect(await jobs(retry)).toEqual([]);
    await expect
      .poll(async () => (await jobs(retry))[0]?.state, { timeout: 32000, intervals: [300, 600] })
      .toBe('WAIT_RETRY');
    const failed = (await jobs(retry))[0];
    expect(failed.digest).toBeTruthy();
    expect(failed.deliveredAt).toBeFalsy();
    expect(failed.checksum).toBeFalsy();
    expect((await request.get('/api/report-artifacts/' + failed.jobId + '/content')).ok()).toBe(
      false,
    );
    // A newly committed receipt must not be included in the sealed retry.
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receiptsZ99',
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S01',
      e2et_order_amount: 9,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
    for (const id of [retry, scheduled]) {
      await expect
        .poll(async () => (await jobs(id))[0]?.state, {
          timeout: 95000,
          intervals: [500, 1000, 1500],
        })
        .toBe('SUCCEEDED');
      const list = await jobs(id);
      expect(list).toHaveLength(1);
      const job = list[0];
      const expected = id === retry ? once : due;
      expect(new Date(job.scheduledAt).getTime()).toBe(expected.getTime());
      expect(new Date(job.deliveredAt).getTime()).toBeGreaterThanOrEqual(expected.getTime());
      const attempts = await read(request, jobPath + job.jobId + '/attempts');
      expect(attempts.map((a: { outcome: string }) => a.outcome)).toEqual(
        id === retry ? ['TRANSIENT', 'SUCCEEDED'] : ['SUCCEEDED'],
      );
      if (id === retry) {
        expect(job.jobId).toBe(failed.jobId);
        expect(job.digest).toBe(failed.digest);
        expect(job.sealedAt).toBe(failed.sealedAt);
      }
      const bytes = await download(request, job.jobId);
      expect(checksum(bytes)).toBe(job.checksum);
      const body = workbook(bytes).join('\n');
      expect(body).toContain(id === retry ? '328' : '319');
      expect(body.includes('Z99')).toBe(id === scheduled);
      expect(
        (
          await db.query(
            'select count(*)::int n,count(artifact)::int files from ab_report_job where subscription_id=$1',
            [id],
          )
        ).rows,
      ).toEqual([{ n: 1, files: 1 }]);
      receipts.push({
        expected,
        attempts,
        digest: job.digest,
        checksum: job.checksum,
        delivered: job.deliveredAt,
      });
      writeFileSync(info.outputPath(id === retry ? 'retry.xlsx' : 'scheduled.xlsx'), bytes);
    }
    writeFileSync(info.outputPath('delivery.json'), JSON.stringify(receipts));
    await page.goto('/reports/view/' + pid + '?jobs=1');
    await expect(page.getByTestId('run-history').locator('a')).toHaveCount(2, { timeout: 30000 });
    await page.getByTestId('run-history').screenshot({ path: info.outputPath('inbox.png') });
    const manual = await registration({ firstAt: new Date(Date.now() + 8000).toISOString() });
    await db.query(`drop trigger ${name} on ab_report_job;
      create trigger ${name} before update of artifact on ab_report_job for each row
      when(new.subscription_id='${manual}'::uuid and new.fence<=3 and new.state='SUCCEEDED')
      execute function ${name}()`);
    await expect
      .poll(async () => (await jobs(manual))[0]?.state, { timeout: 48000 })
      .toBe('FAILED');
    const original = (await jobs(manual))[0];
    expect(original.digest).toBeTruthy();
    await page.goto('/home?workspace=analysis&task=failures#tasks');
    const hub = page.getByTestId('report-task-center');
    const delivery = hub.locator('[data-job="' + original.jobId + '"]');
    await expect(delivery).toContainText(/临时故障|Transient error/, { timeout: 20000 });
    await delivery.screenshot({ path: info.outputPath('failed.png') });
    const endpoint = '/api/report-portal/tasks/' + original.jobId + '/retry';
    const response = page.waitForResponse((r) => r.url().endsWith(endpoint));
    const end_retry = await beginSegment(page, 'retry');
    await delivery.getByRole('button', { name: /重试本次交付|Retry delivery/ }).click();
    expect((await response).status()).toBe(200);
    expect((await request.post(endpoint)).status()).toBe(409);
    await expect
      .poll(async () => (await jobs(manual))[0]?.state, { timeout: 30000 })
      .toBe('SUCCEEDED');
    const recovered = await jobs(manual);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      jobId: original.jobId,
      digest: original.digest,
      attempts: 4,
    });
    expect(checksum(await download(request, original.jobId))).toBe(recovered[0].checksum);
    await hub.getByRole('button', { name: /刷新任务|Refresh tasks/ }).click();
    await expect(delivery.getByTestId('delivery-receipt')).toHaveText(new RegExp(original.jobId));
    await end_retry();
    await delivery.screenshot({ path: info.outputPath('receipt.png') });
  } finally {
    try {
      await db.query(
        'drop trigger if exists ' +
          name +
          ' on ab_report_job; drop function if exists ' +
          name +
          '()',
      );
    } finally {
      await db.end();
      for (const id of subscriptions) await request.delete(path + '/' + id);
    }
  }
};

export const checkP1C06GroupMembershipFollowsThePrinted: Scenario = async (
  { page, request },
  info,
) => {
  const { code } = await sequenceFixture(request, 4);
  const doc = reductionFixture(code);
  doc.layout = {
    kind: 'block',
    blocks: [
      {
        kind: 'groupedTable',
        id: 'grouped',
        dataset: 'orders',
        repeatHeader: true,
        grandTotal: true,
        groups: [{ field: 'seq', subtotal: true }],
        measures: ['amount'],
      },
    ],
  };
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const run = await sealBlock(page);
  const graph = await sealedLineage(request, run.runId);
  const items = graph.instances!.instances!;
  expect(items.map((e) => e.sourceRows)).toEqual([
    [1],
    [1],
    [2],
    [2],
    [3],
    [3],
    [4],
    [4],
    [1, 2, 3, 4],
  ]);
  expect(items.map((e) => e.ranges?.[0])).toEqual([
    ...Array(4).fill(['group/1', 'subtotal/1']).flat(),
    'total/0',
  ]);
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  for (const i of [0, 2, 5, 8]) {
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    const cell = sealed.locator('[data-instance="' + items[i].positions!.at(-1) + '"]');
    await expect(cell).toContainText(i === 8 ? '4' : '1');
    await cell.click();
    await expect(trace.getByTestId('instance-trail').locator('select')).toHaveValue(String(i));
    await expect(trace.getByTestId('instance-ranges')).toContainText(
      items[i].sourceRows!.join(', '),
    );
  }
  await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('group.png') });
};

export const checkP1C06MatrixHitIsPositionalAnd: Scenario = async ({ page, request }, info) => {
  const { code } = await sequenceFixture(request, 4);
  const doc = reductionFixture(code);
  const cell = doc.layout.cells[0];
  cell.content.expr = {
    kind: 'lookup',
    op: 'index',
    args: [cell.content.expr.over, { kind: 'number', value: '3' }],
  };
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const run = await sealBlock(page);
  const graph = await sealedLineage(request, run.runId);
  const entry = graph.instances!.instances!.find((v) => v.target === 'allRows')!;
  expect(entry.ranges).toEqual(['matrix/B2:B2/4/1', 'hit/B2:B2/4/1/3/1/value']);
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
  await sealed.locator('[data-source="allRows"]').click();
  await expect(trace.getByTestId('instance-ranges')).toContainText('B2:B2 [3, 1]');
  await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('matrix.png') });
  const q = page.getByTestId('report-quality');
  await q.locator('summary').first().click();
  await q.getByTestId('repair-field').selectOption('seq');
  const response = page.waitForResponse((r) =>
    r.url().endsWith('/api/report-definitions/quality/repair'),
  );
  await q.getByTestId('repair-review-results').click();
  const result = await response;
  expect(result.status()).toBe(422);
  expect(await result.text()).toContain('NO_EVIDENCE');
  await expect(q.getByTestId('repair-confirm')).toHaveCount(0);
};

export const checkP1C06WindowScopesDistinguishCalendarHistory: Scenario = async (
  { page, request },
  info,
) => {
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const run = await sealBlock(page);
  const items = (await sealedLineage(request, run.runId)).instances!.instances!;
  const months = items.filter((v) => v.target === 'mom');
  expect(months.map((v) => v.ranges?.[0])).toEqual(
    expect.arrayContaining(['window/growth/2026-11/2026-10/2026-11/null']),
  );
  expect(items.find((v) => v.target === 'running')?.ranges).toEqual([
    'window/runningSum/2026-11/2026-09/2026-11/value',
  ]);
  expect(items.find((v) => v.target === 'yoy')?.ranges).toEqual([
    'window/growth/2026-11/2025-11/2026-11/value',
  ]);
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
  await sealed.locator('[data-source="mom"]').nth(1).click();
  await expect(trace.getByTestId('instance-ranges')).toContainText(/空值|Null/);
  await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('window.png') });
};

export const checkP1C08ModeEnglishEnglishChineseDictionary =
  (mode: string, english: boolean): Scenario =>
  async ({ page, request, baseURL }, info) => {
    test.setTimeout(90000);
    const db = await entryDatabase(),
      code = id(),
      doc = orderEntry(code);
    const inserted: string[] = [];
    try {
      // Hold the session lock until fixture cleanup closes this connection.
      await db.query("select pg_advisory_lock(hashtextextended('report-c08-dictionary', 0))");
      // Existing local fixtures may predate the bilingual plugin resources.
      for (const [key, value] of [
        ['e2et_order_type.normal', 'Normal'],
        ['e2et_order_status.draft', 'Draft'],
      ]) {
        const pid = randomUUID().replaceAll('-', '').slice(0, 24);
        const setup = await db.query(
          `insert into ab_i18n_resource(pid,tenant_id,i18n_key,lang,value,source,status)
     select $1,d.tenant_id,$2::varchar,'en-US',$3,'import','approved' from ab_dict d where code='e2et_order_type' and is_current and not deleted_flag
     and not exists (select 1 from ab_i18n_resource where tenant_id=d.tenant_id and i18n_key=$2 and lang='en-US' and not deleted_flag)
     returning pid`,
          [pid, 'dict.' + key + '.label', value],
        );
        if (setup.rowCount) inserted.push(pid);
      }
      if (mode === 'block') {
        const chart = load('charts.block');
        doc.layout = { kind: 'block', blocks: chart.layout.blocks.slice(0, 1) };
        doc.measures = chart.measures.slice(0, 1);
        delete doc.fill.tables[0].columns[0].cell;
      }
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      await page
        .context()
        .addCookies([{ name: 'locale', value: english ? 'en-US' : 'zh-CN', url: baseURL! }]);
      const entry = page.getByTestId('report-entry'),
        tools = entry.getByTestId('entry-tools');
      const open = async () => {
        await page.goto('/reports/view/' + pid);
        await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 30000 });
        await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
      };
      await page.setViewportSize({ width: 390, height: 844 });
      await open();
      const download = page.waitForEvent('download');
      await tools.getByRole('button', { name: /下载填报模板|Download entry template/ }).click();
      const x = await import('xlsx'),
        book = x.read(readFileSync(await (await download).path()), { type: 'buffer' }),
        sheet = book.Sheets[book.SheetNames[0]];
      expect(sheet.D1.v).toBe(english ? 'Order Type' : '订单类型');
      const amount = '123456789012.34';
      x.utils.sheet_add_aoa(
        sheet,
        [
          ['A', amount, code, '普通', 'bad', '是'],
          ['A', '100', code, 'Normal', 'bad', 'No'],
          ['C', '12', code, 'normal', english ? 'Draft' : '草稿', true],
        ],
        { origin: 'A2' },
      );
      await tools.getByTestId('entry-workbook').setInputFiles({
        name: 'orders.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: x.write(book, { type: 'buffer', bookType: 'xlsx' }),
      });
      const staged = tools.getByTestId('entry-staged'),
        issues = tools.getByTestId('entry-issues');
      await expect(
        staged.getByRole('cell', { name: english ? 'Normal' : '普通', exact: true }),
      ).toHaveCount(3);
      await expect(issues.getByRole('button')).toHaveCount(3);
      await issues
        .getByRole('button')
        .filter({ hasText: /列 5|Column 5/ })
        .first()
        .click();
      const correction = tools.getByTestId('entry-correction');
      await correction.getByRole('combobox').selectOption({ label: english ? 'Draft' : '草稿' });
      await correction
        .getByRole('button', { name: /更正本列相同错误|Correct matching errors/ })
        .click();
      await expect(issues.getByRole('button')).toHaveCount(1);
      await expect(
        staged.getByRole('cell', { name: english ? 'Draft' : '草稿', exact: true }),
      ).toHaveCount(3);
      await staged.screenshot({ path: info.outputPath('preview.png') });
      await staged.getByRole('button', { name: /载入并纠错|Load for correction/ }).click();
      await issues.getByRole('button').click();
      const duplicate = entry.locator('#entry-1-2-1');
      await expect(duplicate).toBeFocused();
      await duplicate.fill('B');
      await expect(issues.getByRole('button')).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 844 });
      const exact = entry.getByTestId('entry-exact').first();
      await expect(exact).toHaveText(amount);
      expect(
        await exact.evaluate(
          (e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      await exact.locator('..').screenshot({ path: info.outputPath('mobile.png') });
      const sending = page.waitForResponse(
        (r) => r.url().endsWith(entryApi) && r.request().postDataJSON().action === 'SUBMIT',
      );
      await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
      const result = await sending;
      expect(result.status(), (await result.text()).slice(0, 154)).toBe(200);
      expect((await result.json()).data.current.state).toBe('POSTED');
      const stored = await db.query(
        'select e2et_order_type as kind,e2et_order_status as state,e2et_order_amount::text as amount from mt_e2et_order where e2et_order_title=$1 order by e2et_order_remark',
        [code],
      );
      expect(stored.rows).toEqual(
        [amount, '100.00', '12.00'].map((amount) => ({
          kind: 'normal',
          state: 'draft',
          amount,
        })),
      );
      await open();
      await expect(entry.locator('#entry-1-1-5 option:checked')).toHaveText(
        english ? 'Draft' : '草稿',
      );
      await expect(entry.getByTestId('entry-exact').first()).toHaveText(amount);
    } finally {
      try {
        for (const id of inserted)
          await db.query('delete from ab_i18n_resource where pid=$1', [id]);
      } finally {
        await db.end();
      }
    }
  };

export const checkG02BoundedReaderSearchRechecksLivePublication: Scenario = async ({
  page,
  request,
}) => {
  const code = id();
  const doc = orderEntry(code);
  delete doc.fill;
  doc.title = code;
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const path = '/api/report-library/page?section=favorite&query=' + code;
  const favorites = async () => (await (await request.get(path)).json()).data.items;
  expect(await favorites()).toEqual([]);
  await page.goto('/home?workspace=analysis');
  const center = page.getByTestId('analysis-center');
  const event = page.waitForResponse(
    (r) =>
      r.url().includes('/api/report-library/page?') &&
      new URL(r.url()).searchParams.get('query') === code,
  );
  await center.getByRole('searchbox').fill(code);
  const response = await event;
  expect((await response.body()).byteLength).toBeLessThanOrEqual(65536);
  expect(
    (await response.json()).data.items.map((x: { report: { pid: string } }) => x.report.pid),
  ).toEqual([pid]);
  const card = center.getByTestId('asset-report-' + pid);
  await card.getByRole('button', { name: /收藏|Favorite/ }).click();
  await expect.poll(favorites).toHaveLength(1);
  await center.getByTestId('center-favorite').click();
  await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
  await center.getByRole('searchbox').fill(code);
  await expect(card).toBeVisible();
  await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
  await center.getByTestId('center-refresh').click();
  await expect.poll(favorites).toEqual([]);
  await expect(card).toHaveCount(0);
};
