/** Deterministic tool execution over a real model. This is not a real-LLM reasoning test. */
import { test, expect } from '../../fixtures';

import type { Locator } from '@playwright/test';
import { Client } from 'pg';
import { PG_CONN } from '../../helpers/environments';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole, fetchRoleSnapshot } from '../rbac/rbac-helpers';
import { randomUUID } from 'node:crypto';

// Locate the rendered teal bar independently of animation, DPR and axis margins.
async function paintedBar(canvas: Locator) {
  const point = () =>
    canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext('2d');
      if (!ctx || !el.width || !el.height) return;
      const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
      const hits: number[] = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixels[i] === 46 &&
          pixels[i + 1] === 199 &&
          pixels[i + 2] === 201 &&
          pixels[i + 3] === 255
        )
          hits.push(i / 4);
      }
      if (hits.length < el.width * el.height * 0.12) return;
      const left = hits[0] % el.width,
        right = hits[hits.length - 1] % el.width;
      const index = hits[Math.floor(hits.length / 2)];
      return {
        x: ((left + right) * el.clientWidth) / (2 * el.width),
        y: (Math.floor(index / el.width) * el.clientHeight) / el.height,
      };
    });
  await expect.poll(point).toBeTruthy();
  return (await point())!;
}
test.use({
  storageState: process.env.PW_ADMIN_STORAGE_STATE || 'tests/storage/admin.json',
  locale: 'zh-CN',
  viewport: { width: 1440, height: 1000 },
});

for (const semantic of [false, true])
  test(
    'AuraBot analysis saves an executable report and reopens its data ' +
      (semantic ? 'semantic' : 'model'),
    async ({ page, browser }, info) => {
      test.setTimeout(120000);
      page.on('pageerror', (error) => console.log('[analytics-page-error]', error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') console.log('[analytics-console-error]', message.text());
      });

      const title = `订单分析验证 ${Date.now()}`;
      const order = () =>
        page.request.post('/api/dynamic/e2et_order/create', {
          data: {
            e2et_order_title: title,
            e2et_order_type: 'normal',
            e2et_order_urgent: false,
            e2et_order_status: 'draft',
          },
        });
      const fixture = await order();
      expect(fixture.status()).toBe(200);
      expect(String((await fixture.json()).code)).toMatch(/^(0|200)$/);
      await page.goto('/home', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const toggle = document.querySelector('[data-testid="ai-panel-toggle"]');
        return toggle && Object.keys(toggle).some((key) => key.startsWith('__reactProps$'));
      });
      const panel = page.getByTestId('aurabot-panel');
      if (!(await panel.isVisible())) await page.getByTestId('ai-panel-toggle').click();
      await expect(panel).toBeVisible();
      await panel.getByTestId('aurabot-history-trigger').click();
      await panel.getByTestId('aurabot-new-session').click();
      await expect(panel.getByTestId('aurabot-history-dropdown')).toHaveCount(0);
      const shot = async (id: string) => {
        await page.screenshot({ path: info.outputPath(id + '.png'), fullPage: true });
      };
      const key = 'bi_' + randomUUID().replaceAll('-', '').slice(0, 12);
      if (semantic) {
        const yaml = `version: "0.1"
semantic_model:
  code: ${key}
  label: { en-US: Protected orders, zh-CN: 受保护订单 }
  model_ref: e2et_order
  primary_entity: order_id
entities:
  - { name: order_id, type: primary, field_ref: id }
dimensions:
  - code: e2et_order_title
    label: { en-US: Title, zh-CN: 标题 }
    field_ref: e2et_order_title
    type: categorical
measures:
  - { code: count_orders, agg: COUNT, expr: "*" }
metrics:
  - code: cnt
    label: { en-US: Orders, zh-CN: 订单数 }
    type: simple
    type_params: { measure: count_orders }
    required_permissions: [model.e2et_order.read]
`;
        const published = await page.request.post('/api/semantic/publish', {
          data: { yaml, pluginCode: 'test-fixtures' },
        });
        expect(published.status(), await published.text()).toBe(200);
      }
      const query = {
        ...(semantic ? { semanticModelCode: key } : {}),
        modelCode: 'e2et_order',
        dimensions: ['e2et_order_title'],
        metrics: [{ field: semantic ? 'cnt' : 'pid', aggregation: 'count', alias: 'cnt' }],
        filters: [{ field: 'e2et_order_title', operator: 'eq', value: title }],
        orderBy: [{ field: 'cnt', direction: 'desc' }],
        limit: 5,
      };
      const input = panel.locator('textarea').first();
      await expect(input).toBeEnabled();
      await input.fill(
        '@@AURABOOT_STUB_TOOL_USE@@ ' +
          JSON.stringify({
            name: 'aurabot_chat-bi',
            input: {
              ...query,
              chartType: semantic ? 'bar' : 'table',
              interpretation: '订单数量分析',
            },
          }),
      );
      await input.press('Enter');
      const card = panel.getByTestId('chatbi-result-card');
      await expect(card).toBeVisible({ timeout: 45000 });
      await expect(card).toHaveAttribute('data-row-count', '1');
      if (!semantic) {
        await expect(card).toContainText(title);
        await expect(card.locator('thead')).toContainText('数量');
        await expect(card.locator('thead')).toContainText('订单标题');
      }
      await expect(card.getByText('还没有已记录的建议。', { exact: false })).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      if (semantic) {
        await card.getByTestId('analysis-mark').selectOption('table');
        await expect(card.locator('thead')).toContainText('订单数');
        await card.getByTestId('analysis-mark').selectOption('horizontalBar');
        await card.getByTestId('analysis-theme').selectOption('macarons');
        await card.getByTestId('analysis-legend').uncheck();
        const chart = card.getByTestId('chatbi-chart-area').locator('canvas').first();
        await chart.click({ position: await paintedBar(chart) });
        await expect(card.locator('tbody')).toContainText(title);
        await card.getByRole('button', { name: /清除临时选中/ }).click();
        await expect(card.locator('tbody')).toHaveCount(0);
      }
      await shot('analysis');
      const analysisId = await card.getAttribute('data-analysis-id');
      if (semantic) {
        const audit = new Client(PG_CONN);
        await audit.connect();
        try {
          expect(analysisId).toBeTruthy();
          await expect(async () => {
            const stored = await audit.query(
              `select conversation_id::text as cid, message_type, content,
                count(*) over ()::int as total
               from ab_im_message where conversation_id = (
                 select conversation_id from ab_im_message where card_payload::text like $1
                 order by created_at desc limit 1
               ) order by seq desc limit 1`,
              ['%' + analysisId + '%'],
            );
            expect(stored.rows).toHaveLength(1);
            const { cid, total, content, message_type } = stored.rows[0];
            const response = await page.request.get('/api/ai/aurabot/conversations');
            expect(response.ok()).toBeTruthy();
            const summary = (await response.json()).data.find(
              (item: { conversationId: string }) => String(item.conversationId) === cid,
            );
            expect(summary.messageCount).toBe(total);
            expect(summary.lastMessageType).toBe(message_type);
            expect(summary.lastMessagePreview ?? null).toBe(
              content?.trim().replace(/\s+/g, ' ').slice(0, 80) || null,
            );
          }).toPass({ timeout: 15000 });
          await expect
            .poll(
              async () =>
                (
                  await audit.query(
                    'select count(*)::int n from ab_semantic_query_log where metric_pids::text like $1',
                    ['%' + key + '%'],
                  )
                ).rows[0].n,
            )
            .toBeGreaterThan(0);
        } finally {
          await audit.end();
        }
      }
      expect(analysisId).toBeTruthy();
      const dash = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/dashboards',
      );
      await card.getByTestId('chatbi-save-dashboard').click();
      const dashboard = await dash;
      expect(dashboard.status(), await dashboard.text()).toBe(200);
      expect(dashboard.request().postDataJSON().widgets[0].config.dataSource).toMatchObject(query);
      await expect(card.getByTestId('chatbi-saved-dashboard')).toBeVisible();
      const dashboardData = (await dashboard.json()).data;
      expect(dashboardData.extension.analyticsOrigin.analysisId).toBe(analysisId);
      const storedDash = await page.request.get('/api/dashboards/' + dashboardData.pid);
      expect((await storedDash.json()).data.widgets[0].config.dataSource).toMatchObject(query);
      if (semantic)
        expect((await storedDash.json()).data.widgets[0]).toMatchObject({
          type: 'smart-bar-chart',
          config: {
            style: { colorTheme: 'macarons', showLegend: false },
            visualization: { horizontal: true },
            linkage: { enabled: true, groupId: 'analysis' },
          },
        });
      if (semantic) {
        const viewer = await page.context().newPage();
        const fetchData = viewer.waitForResponse(
          (r) => r.url().includes('/widgets/chatbi_chart/data') && r.request().method() === 'POST',
          { timeout: 20000 },
        );
        await viewer.goto('/home');
        await viewer.getByTestId('open-analysis-center').click();
        const center = viewer.getByTestId('analysis-center');
        await center.getByRole('combobox').selectOption('dashboard');
        await center.getByRole('searchbox').fill('订单数量分析');
        const asset = center.getByTestId('asset-dashboard-' + dashboardData.code);
        await expect(asset).toContainText('问数');
        await asset.getByRole('button').click();
        await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
        await center.getByTestId('center-favorite').click();
        await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
        await center.getByRole('combobox').selectOption('dashboard');
        await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
        await viewer.screenshot({ path: info.outputPath('center-dashboard.png') });
        await asset.getByRole('link').click();
        expect((await (await fetchData).json()).data.rows).toEqual([
          { cnt: 1, e2et_order_title: title },
        ]);
        await paintedBar(viewer.locator('canvas').first());
        await viewer.screenshot({ path: info.outputPath('dashboard.png') });
        await viewer.close();
      }
      let saves = 0;
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/api/report-definitions')) saves++;
      });
      await card.getByTestId('chatbi-save-report').click();
      await expect(page.getByTestId('analysis-report-review')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('analysis-report-review')).not.toBeVisible();
      expect(saves).toBe(0);
      await expect(card).toBeVisible();
      for (const mode of ['block', 'cellGrid']) {
        await card.getByTestId('chatbi-save-report').click();
        const review = page.getByTestId('analysis-report-review');
        await review.getByTestId('analysis-' + mode).click();
        await review.getByLabel('报表名称').fill('订单数量分析 ' + mode);
        await review.getByRole('checkbox').check();
        await review.getByLabel('采用的分析说明').fill('仅统计选定标题');
        await expect(review.getByTestId('analysis-report-confirm')).toHaveCount(0);
        if (semantic) await expect(review.getByText(/· 订单数 ·/)).toBeVisible();
        if (semantic)
          await expect(review.getByTestId('analysis-output')).toContainText(
            mode === 'block' ? '静态图' : '明细表',
          );
        await shot(mode + '-review');
        const preview = page.waitForResponse((r) =>
          r.url().includes('/api/report-definitions/paper'),
        );
        await review.getByTestId('analysis-report-preview').click();
        const paper = await preview;
        expect(paper.status(), (await paper.text()).slice(0, 500)).toBe(200);
        await expect(review.getByTestId('analysis-paper')).toContainText(title);
        if (semantic)
          await expect(review.getByTestId('output-check')).toContainText(
            mode === 'block' ? '静态图片' : '仅运行时交互',
          );
        if (semantic && mode === 'block') {
          const plot = review.getByTestId('native-plot');
          await expect(plot).toBeVisible();
          await expect(plot.locator('text').filter({ hasText: '订单数' })).toHaveCount(0);
        }
        await test.step('R7 trace the BI aggregation behind the presentation measure', async () => {
          const trace = review.getByTestId('result-lineage');
          await trace.locator('summary').first().click();
          const select = trace.getByRole('combobox');
          const metric = select.locator('option[data-kind=MEASURE]').first();
          await expect(metric).toBeAttached();
          await select.selectOption((await metric.getAttribute('value')) ?? '');
          await expect(trace.getByTestId('lineage-inputs')).toContainText(
            /智能问数|Agent analysis/,
          );
          await expect(
            trace.getByTestId('lineage-inputs').locator('[data-kind=FIELD]').first(),
          ).toContainText(/求和|非空数|平均|去重数|最大|最小|Sum|Count|Average|Distinct|Max|Min/);
          await shot(mode + '-lineage');
          await trace.locator('summary').first().click();
        });
        await shot(mode + '-preview');
        const createdPromise = page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            new URL(r.url()).pathname === '/api/report-definitions',
        );
        await review.getByTestId('analysis-report-confirm').click();
        const created = await createdPromise;
        expect(created.status(), (await created.text()).slice(0, 400)).toBe(200);
        const saved = (await created.json()).data;
        await expect(card.getByTestId('chatbi-saved-report')).toHaveAttribute(
          'href',
          '/report-designer/' + saved.pid,
        );
        const persisted = (
          await (await page.request.get('/api/report-definitions/' + saved.pid)).json()
        ).data;
        expect(persisted.dsl.layout.kind).toBe(mode);
        expect(persisted.dsl.datasets[0].source).toMatchObject({
          analysisId,
          kind: 'analysis',
          query,
        });
        expect(persisted.dsl.description).toBe('仅统计选定标题');
        if (semantic) {
          expect(persisted.dsl.charts).toMatchObject([
            {
              mark: 'horizontalBar',
              color: '#2ec7c9',
              levels: ['value1'],
              field: 'value2',
              aggregate: 'max',
            },
          ]);
          if (mode === 'block')
            expect(persisted.dsl.layout.blocks[0]).toMatchObject({
              kind: 'chart',
              shape: 'horizontalBar',
              legend: false,
              series: [{ color: '#2ec7c9' }],
            });
        }
        const forged = created.request().postDataJSON();
        forged.code = 'changed_' + randomUUID().slice(0, 8);
        forged.dsl.datasets[0].source.query.limit = 4;
        const rejected = await page.request.post('/api/report-definitions', { data: forged });
        expect(rejected.status()).toBe(400);
        expect(
          (await page.request.get('/api/report-definitions/by-code/' + forged.code)).status(),
        ).toBe(404);
        const extra = await order();
        expect(String((await extra.json()).code)).toMatch(/^(0|200)$/);
        const expected = mode === 'block' ? 2 : 3;
        const editor = await page.context().newPage();
        await editor.goto('/home?workspace=analysis');
        const library = editor.getByTestId('analysis-center');
        await library.getByRole('combobox').selectOption('design');
        await library.getByRole('searchbox').fill('订单数量分析 ' + mode);
        await library
          .getByTestId('asset-design-' + saved.pid)
          .getByRole('link')
          .click();
        await expect(editor.getByTestId('studio-tools').first()).toBeVisible();
        await editor.screenshot({ path: info.outputPath(mode + '-editor.png') });
        const tools = editor.getByTestId('studio-tools');
        if (mode === 'block') {
          await editor.getByTestId('canvas-table').first().click();
          await tools.getByRole('button', { name: '创建副本' }).click();
          await expect(editor.getByTestId('canvas-table')).toHaveCount(2);
        } else {
          await editor.locator('[data-slot="B2"]').click();
          await tools.getByRole('button', { name: '选区加粗' }).click();
          await expect(tools.getByRole('button', { name: '选区加粗' })).toHaveAttribute(
            'aria-pressed',
            'true',
          );
        }
        await tools.getByRole('button', { name: '回退一步' }).click();
        await tools.getByRole('button', { name: '前进一步' }).click();
        await tools.getByRole('button', { name: '回退一步' }).click();
        await tools.getByRole('button', { name: '校验设计' }).click();
        const commit = editor.waitForResponse(
          (r) =>
            r.request().method() === 'PUT' &&
            r.url().endsWith('/api/report-definitions/' + saved.pid),
        );
        await tools.getByRole('button', { name: '提交设计' }).click();
        expect((await commit).status()).toBe(200);
        await expect(editor.getByTestId('report-runtime')).toBeVisible();
        await editor.reload({ waitUntil: 'domcontentloaded' });
        const runtime = editor.getByTestId('report-runtime');
        await runtime.locator('summary').first().click();
        const response = editor.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
        );
        await runtime.getByRole('button', { name: '运行并封存' }).click();
        const run = (await (await response).json()).data;
        await expect(runtime.getByTestId('sealed-preview')).toContainText(title, {
          timeout: 30000,
        });
        await test.step('R7 recheck the sealed source, native chart and current report impact', async () => {
          const trace = runtime.getByTestId('sealed-preview').getByTestId('result-lineage');
          await trace.locator('summary').first().click();
          const select = trace.getByRole('combobox', { name: '选择结果或依赖', exact: true });
          const target = select
            .locator(semantic ? 'option[data-kind=CHART]' : 'option[data-kind=MEASURE]')
            .first();
          await expect(target).toBeAttached();
          await select.selectOption((await target.getAttribute('value'))!);
          await expect(trace.getByTestId('lineage-inputs')).toContainText(
            /智能问数|Agent analysis/,
          );
          await expect(trace.getByTestId('lineage-access')).toContainText(/已复核|verified/);
          const impact = trace.getByTestId('review-impact');
          await impact.locator('summary').click();
          await expect(impact).toContainText(/活动订阅|Active subscriptions/);
          await trace.screenshot({ path: info.outputPath(mode + '-sealed-lineage.png') });
          await trace.locator('summary').first().click();
        });
        if (semantic) {
          const board = runtime.getByTestId('native-board');
          const mark = board.locator('[data-mark]');
          await expect(mark).toHaveAccessibleName(new RegExp(title + '.* ' + expected + '$'));
          await mark.click();
          await expect(board.getByTestId('chart-selection')).toContainText(title);
          await board.screenshot({ path: info.outputPath(mode + '-board.png') });
          await board.getByTestId('chart-selection').click();
          await expect(board.getByTestId('chart-selection')).toHaveCount(0);
        }
        const path = '/api/report-runs/' + run.runId;
        const sheet = (await (await editor.request.get(path + '/pages/1')).json()).data.pages[0];
        if (semantic && mode === 'block')
          expect(sheet.lines.find((line: { plot?: unknown }) => line.plot).plot.legend).toBe(false);
        const cells = sheet.lines.flatMap((l: { boxes: { raw: string }[] }) =>
          l.boxes.map((b) => String(b.raw)),
        );
        expect(cells).toContain(String(expected));
        await runtime
          .getByTestId('paper-sheet')
          .first()
          .screenshot({ path: info.outputPath(mode + '-sealed.png') });
        for (const format of ['pdf', 'xlsx']) {
          const exportJob = await editor.request.post(path + '/exports?format=' + format, {
            timeout: 30000,
            headers: { 'Idempotency-Key': randomUUID() },
          });
          const job = (await exportJob.json()).data.jobId;
          await expect
            .poll(
              async () =>
                (await (await editor.request.get('/api/report-jobs/' + job)).json()).data.state,
              { timeout: 30000 },
            )
            .toBe('SUCCEEDED');
          const bytes = await (
            await editor.request.get('/api/report-artifacts/' + job + '/content')
          ).body();
          if (format === 'pdf') {
            const { execFileSync } = await import('node:child_process');
            const pdf = execFileSync('pdftotext', ['-layout', '-', '-'], {
              input: bytes,
            }).toString();
            expect(pdf.replace(/\s/g, '')).toContain(title.replace(/\s/g, ''));
            expect(pdf).toMatch(new RegExp('\\b' + expected + '\\b'));
          } else {
            const xlsx = await import('xlsx');
            const book = xlsx.read(bytes, { type: 'buffer' });
            const rows = xlsx.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], {
              header: 1,
            });
            expect(
              rows.some((row) => row.includes(title) && row.map(String).includes(String(expected))),
            ).toBeTruthy();
          }
        }
        await editor.close();
        const db = new Client(PG_CONN);
        await db.connect();
        try {
          await expect
            .poll(
              async () =>
                (
                  await db.query(
                    "select props->>'format' fmt from ab_behavior_event where event_name='analytics_report_used' and interaction_id=$1 and props->>'targetKey'=$2 and props->>'originalQuery'='true' order by fmt",
                    [analysisId, saved.pid],
                  )
                ).rows,
              { timeout: 15000 },
            )
            .toEqual([{ fmt: 'pdf' }, { fmt: 'xlsx' }]);
        } finally {
          await db.end();
        }
        if (!semantic && mode === 'block') {
          const code = key + '_user';
          const role = await page.request.post('/api/roles', {
            data: {
              code,
              name: code,
              type: 'custom',
              status: 'active',
              scopeType: 'tenant',
              defaultDataScopeType: 'all',
            },
          });
          const rolePid = (await role.json()).data.pid;
          const tree = (await (await page.request.get('/api/permissions/tree')).json()).data;
          type Permission = { id: string; code: string; children?: Permission[] };
          const ids = new Map<string, string>();
          function collect(nodes: Permission[]) {
            for (const node of nodes) {
              ids.set(node.code, node.id);
              collect(node.children ?? []);
            }
          }
          collect(tree);
          const read = 'model.e2et_order.read';
          const set = async (codes: string[], granted: boolean) => {
            const r = await page.request.put('/api/permissions/matrix/' + rolePid + '/batch', {
              data: codes.map((k) => ({ permissionId: ids.get(k), granted })),
            });
            expect(String((await r.json()).code)).toBe('0');
          };
          await set(
            ['report.definition.view', 'report.definition.manage', read, 'e2et.order.read'],
            true,
          );
          const user = await provisionOwnedTenantUser(page, code, [code]);
          const session = await openAsRole(browser, user.email, user.password, 'zh-CN');
          try {
            const trial = () =>
              session.page.request.post('/api/report-definitions/paper', {
                data: paper.request().postDataJSON(),
              });
            const before = await trial();
            expect(before.status(), (await before.text()).slice(0, 250)).toBe(200);
            expect(await before.text()).toContain(title);
            await set([read], false);
            await expect
              .poll(async () =>
                (await fetchRoleSnapshot(session.page)).permissionCodes.includes(read),
              )
              .toBe(false);
            const denied = await trial();
            expect(denied.status()).toBe(403);
            expect(await denied.text()).not.toContain(title);
          } finally {
            await session.context.close();
          }
        }
      }
    },
  );
