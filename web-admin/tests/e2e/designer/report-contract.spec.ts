import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test.use({ locale: 'zh-CN' });
test.setTimeout(100000);
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve('../platform/src/test/resources/report/v2.1', name + '.json'), 'utf8'),
  );
const key = () => 'r' + randomUUID().replaceAll('-', '').slice(0, 12);

async function upload(page: Page, input: unknown) {
  const compiled = waitForCompile(page);
  await page.getByLabel(/模板文件|Template file/).setInputFiles({
    name: 'template.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(input)),
  });
  return compiled;
}
async function waitForCompile(page: Page) {
  const response = await page.waitForResponse(
    (r) => r.url().includes('/api/report-definitions/compile?') && r.request().method() === 'POST',
  );
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}
async function start(page: Page, code: string) {
  await page.goto('/report-designer');
  await page
    .getByRole('button', { name: /导入报表模板|Import report template/ })
    .click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
}
async function create(
  page: Page,
  doc: ReturnType<typeof fixture>,
  code: string,
  steps: number,
  edges: number,
) {
  await start(page, code);
  const compiled = await upload(page, { format: 'auraboot.report-template', version: 2, dsl: doc });
  const plan = page.getByTestId('report-plan');
  await expect(plan).toContainText(new RegExp(steps + ' .*' + edges + ' '));
  expect(compiled.digest).toMatch(/^[a-f0-9]{64}$/);
  await expect(plan).not.toContainText(compiled.digest);
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: doc.title, exact: true })).toBeVisible();
  const recompiled = waitForCompile(page);
  await page.getByRole('button', { name: /重新编译|Recompile/ }).click();
  expect((await recompiled).digest).toBe(compiled.digest);
  await expect(plan).toBeVisible();
  await expect(plan).not.toContainText(compiled.digest);
  const pid = page.url().split('/').pop();
  const response = await page.request.get('/api/report-definitions/' + pid);
  expect((await response.json()).data).toMatchObject({ code, version: 1, dsl: doc });
  await page.screenshot({ path: test.info().outputPath(code + '.png') });
  return '/api/report-definitions/' + pid;
}

test('R01 and R03 author imports Block, saves, reopens and cannot downgrade', async ({ page }) => {
  const doc = fixture('operations.block');
  const url = await create(page, doc, key(), 17, 49);
  for (const bad of [
    { ...doc, version: '2.0.0' },
    { ...doc, extra: true },
    { version: '1.0.0', body: [] },
  ]) {
    const res = await page.request.put(url, { data: { revision: 1, title: 'invalid', dsl: bad } });
    expect([400, 422]).toContain(res.status());
    expect((await (await page.request.get(url)).json()).data).toMatchObject({
      version: 1,
      dsl: doc,
    });
  }
});
test('R01 and R03 CellGrid rejects invalid left parent and locates the cell', async ({ page }) => {
  const doc = fixture('budget.cellgrid');
  await create(page, doc, key(), 30, 81);
  doc.layout.cells.find((c: { id: string }) => c.id === 'person').scope.left.cell = 'person';
  expect(await upload(page, doc)).toMatchObject({
    diagnostic: { code: 'LEFT_PARENT' },
    sourceId: 'person',
  });
  const alert = page.getByRole('alert').filter({ hasText: /左父格|downward expanding/ });
  await expect(alert).not.toContainText(/LEFT_PARENT|person/);
  await expect(page.locator('#report-source-person')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#report-source-person')).toHaveText('B3');
  await alert.getByRole('button', { name: /B3/ }).click();
  await expect(page.locator('[data-slot="B3"]')).toBeFocused();
  await expect(page.getByRole('button', { name: /保存报表|Save report/ })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('parent.png') });
});
test('R03 compiles child and reconciliation and rejects revision drift and recursion', async ({
  page,
}) => {
  const child = key(),
    root = key();
  await create(page, fixture('orderList.block'), child, 4, 6);
  const doc = fixture('reconciliation.cellgrid');
  const ref = doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail').content;
  ref.reportCode = child;
  await create(page, doc, root, 46, 179);
  ref.revision = 2;
  expect(await upload(page, doc)).toMatchObject({
    diagnostic: { code: 'CHILD_REVISION' },
    sourceId: 'orderDetail',
  });
  await expect(
    page.getByRole('alert').filter({ hasText: /指定版本|referenced child/ }),
  ).toContainText('C6');
  ref.revision = 1;
  ref.reportCode = root;
  expect(await upload(page, doc)).toMatchObject({
    diagnostic: { code: 'CHILD_CYCLE' },
    sourceId: 'orderDetail',
  });
  const cycle = page.getByRole('alert').filter({ hasText: /循环引用|recursive child/ });
  await expect(cycle).toContainText('C6');
  await expect(cycle).not.toContainText(/CHILD_CYCLE|orderDetail/);
  await cycle.screenshot({ path: test.info().outputPath('RPT-C05-N-boundary.png') });
});

test('R03 server rejects all frozen invalid documents and exposes only plan summaries', async ({
  request,
}) => {
  const cell = (d: any, id: string) => d.layout.cells.find((c: { id: string }) => c.id === id);
  const a = (d: any) => d.layout.analytics;
  const cases: [string, (d: any) => unknown][] = [
    ['INCOMPLETE_JOIN', (d) => a(d).relations[0].keys.shift()],
    ['BAND_JOIN', (d) => a(d).relations[1].keys.shift()],
    ['MEASURE_LEVEL', (d) => (cell(d, 'salesValue').scope.top.cell = 'quarter')],
    ['AXIS_CHAIN', (d) => (cell(d, 'month').scope.top = { mode: 'none' })],
    ['BAND_MERGE', (d) => (d.layout.merges[0].rowSpan = 3)],
    ['MERGE_COLLISION', (d) => (d.layout.merges[0].columnSpan = 4)],
    ['SCHEMA', (d) => (d.execution.maxLogical = 0)],
    ['SCHEMA', (d) => (d.execution.storage = 'heap')],
    ['SCHEMA', (d) => (d.layout.unknown = 1)],
    ['SCHEMA', (d) => (a(d).bands[0].rows = [1, 2])],
    ['SCHEMA', (d) => delete cell(d, 'mom').content.operation.months],
    ['SCHEMA', (d) => (cell(d, 'priorVisible').content.operation.offset = 0)],
    ['SCHEMA', (d) => (cell(d, 'position').content.operation.months = 1)],
    ['SCHEMA', (d) => delete cell(d, 'orderDetail').content.revision],
    ['SCHEMA', (d) => (a(d).relations[0].sql = 'raw')],
    ['SCHEMA', (d) => a(d).axes[0].levels.push('month')],
    ['LIMITS', (d) => (d.execution.maxStored = 200000000)],
    ['JOIN_TYPE', (d) => (a(d).relations[0].keys[0].detail = 'amount')],
    ['JOIN_DUPLICATE', (d) => (a(d).relations[0].keys[1].master = 'regionId')],
    ['CARDINALITY', (d) => (a(d).relations[0].cardinality = 'oneToOne')],
    ['BAND_PARENT', (d) => (a(d).bands[1].lastRow = 'areaTotal')],
    ['BAND_ANCHOR', (d) => (a(d).bands[0].anchor = 'lost')],
    ['BAND_PARENT', (d) => (a(d).bands[2].parentBand = 'area')],
    ['BAND_RELATION', (d) => (a(d).bands[2].relation = 'lost')],
    ['LEVEL_ORDER', (d) => a(d).axes[0].levels.reverse()],
    ['AXIS_BINDING', (d) => (a(d).axes[0].period = 'region')],
    ['WINDOW_INPUT', (d) => (cell(d, 'first').content.input = 'balance')],
    ['WINDOW_GRAIN', (d) => cell(d, 'mom').content.partitionBy.pop()],
    ['WINDOW_ORDER', (d) => (cell(d, 'position').content.orderBy = 'month')],
    ['WINDOW_POSITION', (d) => (cell(d, 'position').content.at = 'current')],
    ['DETAIL_SCOPE', (d) => (cell(d, 'paidLine').content.relation = 'orders')],
    ['DETAIL_MEASURE', (d) => (cell(d, 'ordersSum').content.measure = 'paid')],
    ['SUBREPORT_BINDING', (d) => cell(d, 'orderDetail').content.bindings.pop()],
    ['CYCLE', (d) => (cell(d, 'balance').content.expr.left.cell = 'balance')],
    ['MISSING_CELL', (d) => (cell(d, 'balance').content.expr.right.cell = 'gone')],
  ];

  const valid = fixture('reconciliation.cellgrid');
  for (const [code, edit] of cases) {
    const d = structuredClone(valid);
    edit(d);
    const response = await request.post('/api/report-definitions/compile?code=root', { data: d });
    expect(response.status(), code).toBe(200);
    const body = (await response.json()).data;
    const expected: Record<string, string> = {
      MISSING_CELL: 'MISSING_REF',
      DETAIL_MEASURE: 'MEASURE_SOURCE',
    };
    expect.soft(body.diagnostic?.code, code).toBe(expected[code] || code);
    expect(body).not.toHaveProperty('spec');
    expect(body).not.toHaveProperty('datasets');
  }
});

test('R02 non-2.1 definition is rejected and professional templates follow the distribution', async ({
  page,
  request,
}) => {
  const code = key();
  const dsl = {
    $schema: 'auraboot://schemas/report/v1',
    version: '1.0.0',
    title: code,
    page: {
      size: 'A4',
      orientation: 'portrait',
      margin: { top: 10, left: 10, right: 10, bottom: 10 },
    },
    dataSources: {},
    body: [],
  };
  const saved = await request.post('/api/report-definitions', { data: { code, title: code, dsl } });
  expect(saved.status()).toBe(400);
  const caps = await request.get('/api/report-definitions/capabilities');
  expect(caps.status()).toBe(200);
  const enterprise = process.env.REPORT_TEST_EDITION === 'enterprise';
  expect((await caps.json()).data).toEqual(
    enterprise ? { jasper: ['csv', 'html', 'pdf', 'xlsx'] } : {},
  );
  await start(page, key());
  const action = page.getByRole('button', { name: /专业模板|Professional templates/ });
  if (enterprise) {
    await action.click();
    await expect(page.getByTestId('professional-templates')).toBeVisible();
  } else await expect(action).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('distribution.png') });
});

test('AI02 review unique parent change, undo, recompile and save', async ({ page }) => {
  const doc = fixture('budget.cellgrid');
  await start(page, key());
  const person = doc.layout.cells.find((c: { id: string }) => c.id === 'person');
  person.scope.left.cell = 'person';
  await upload(page, doc);
  const delta = page.getByTestId('repair-diff');
  await expect(delta.locator('del')).toHaveText('B3');
  await expect(delta.locator('ins')).toHaveText('A3');
  const apply = delta.getByRole('button', { name: /应用修复并编译|Apply fix and compile/ });
  await apply.click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.getByRole('button', { name: /撤销本次修复|Undo this repair/ }).click();
  await expect(delta).toBeVisible();
  await expect(page.getByRole('button', { name: /保存报表|Save report/ })).toBeDisabled();
  await apply.click();
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  person.scope.left.cell = 'region';
  const result = (
    await (await page.request.get('/api/report-definitions/' + page.url().split('/').pop())).json()
  ).data;
  expect(result.dsl).toEqual(doc);
});

test('WS08 locates a cross-sheet step and its invalid condition without replacing the valid document', async ({
  page,
}) => {
  await start(page, key());
  const doc = fixture('arrays.cellgrid');
  const cell = doc.layout.tabs[0].layout.cells[0];
  cell.rules = [{ op: 'always', visual: 'bar', minimum: '0', maximum: '100' }];
  const plan = await upload(page, doc);
  expect(plan.inspection.nodes).toHaveLength(plan.steps);
  expect(plan.inspection.nodes.flatMap((n: { inputs: number[] }) => n.inputs)).toHaveLength(
    plan.edges,
  );
  expect(JSON.stringify(plan.inspection)).not.toContain(cell.id);
  const inspector = page.getByTestId('plan-inspector');
  await inspector.locator('summary').click();
  await inspector.getByRole('searchbox').fill('销售明细!A1');
  const step = inspector.getByTestId('plan-step');
  await expect(step).toContainText('销售明细!A1');
  await step.getByRole('button', { name: /定位来源|Locate source/ }).click();
  await expect(page.locator('[data-slot="A1"]')).toBeFocused();
  cell.rules[0].minimum = '110';
  const invalid = await upload(page, doc);
  expect(invalid.sourceId).toBe(cell.id);
  expect(invalid.diagnostic.code).toBe('RULE_DOMAIN');
  const alert = page.getByRole('alert').filter({ hasText: '销售明细!A1' });
  await alert.getByRole('button').click();
  await expect(page.getByTestId('condition-rule').first().locator('button').first()).toBeFocused();
});

for (const kind of ['block', 'cellgrid']) {
  test(
    'R9 ' +
      kind +
      ' requires explicit chart rebinding before compiling and loading a rejected template',
    async ({ page }, info) => {
      const doc = fixture('charts.' + kind);
      const original = doc.charts[0].field;
      doc.charts[0].field = 'retiredAmount';
      await start(page, key());
      const failed = await upload(page, doc);
      expect(failed.diagnostic).toBeTruthy();
      const desk = page.getByTestId('repair-review');
      const binding = desk.getByTestId('repair-binding');
      await expect(binding).toHaveValue('');
      await expect(desk.getByTestId('repair-confirm')).toHaveCount(0);
      await expect(binding.locator('option')).toHaveCount(2);
      await binding.selectOption(original);
      await expect(desk.getByTestId('repair-plans')).toContainText(/编译未通过|Compile failed/);
      await expect(desk.getByTestId('repair-plans')).toContainText(/编译通过|Compiled/);
      await desk.screenshot({ path: info.outputPath('bindings.png') });
      await desk.getByTestId('repair-confirm').click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await page.getByRole('button', { name: /撤销修复导入|Undo repaired import/ }).click();
      await expect(page.getByTestId('report-plan')).toHaveCount(0);
      await upload(page, doc);
      await binding.selectOption(original);
      await desk.getByTestId('repair-confirm').click();
      await page.getByRole('button', { name: /保存报表|Save report/ }).click();
      await page.waitForURL(/report-designer\/[^/]+$/);
      const stored = await page.request.get(
        '/api/report-definitions/' + page.url().split('/').pop(),
      );
      doc.charts[0].field = original;
      expect((await stored.json()).data.dsl).toEqual(doc);
    },
  );
}

test('R9 rejects a partial repair when a second broken chart still fails compilation', async ({
  page,
}) => {
  const doc = fixture('charts.block');
  const field = doc.charts[0].field;
  doc.charts[0].field = 'firstMissing';
  doc.charts[1].field = 'secondMissing';
  await start(page, key());
  expect((await upload(page, doc)).diagnostic).toBeTruthy();
  const desk = page.getByTestId('repair-review');
  await desk.getByTestId('repair-binding').selectOption(field);
  await expect(desk).toContainText(/候选仍有编译错误|candidate failed compilation/);
  await expect(desk.getByTestId('repair-confirm')).toBeDisabled();
  await desk.getByRole('button', { name: /放弃建议|Discard proposal/ }).click();
  await expect(desk).toHaveCount(0);
  await expect(page.getByTestId('report-plan')).toHaveCount(0);
});
