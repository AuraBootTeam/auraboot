import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  post,
  save,
  preview,
  seed,
  block,
  sealBlock,
  catalogApi,
  command,
  studio,
  quality,
  publishData,
  consumeData,
} from './report-dataset-support';

export const checkDP04MaterializedPartitionsRefreshAfterAnAuthorized: Scenario = async ({
  page,
  request,
}) => {
  test.setTimeout(180000);
  const code = id();
  const create = (n: number) =>
    post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_amount: n,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
  await create(1);
  const seq = '(i + (e2et_order_amount-1)*1536)';
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      'SELECT pid,' +
      seq +
      ' AS seq, (i % 4) AS bucket,' +
      seq +
      " AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,1536) AS series(i) WHERE e2et_order_title = '" +
      code +
      "' AND (e2et_order_amount=1 OR i=1)",
    fields: ['seq', 'bucket', 'amount'].map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: 'number',
      operators: ['eq'],
      sortable: true,
    })),
  });
  await page.setViewportSize({ width: 1640, height: 1260 });
  await studio(page, code);
  await command(page, /命名查询|Named query/).click();
  await page.getByLabel(/已发布查询|Published query/).selectOption(code, { timeout: 15000 });
  for (const f of ['seq', 'bucket', 'amount']) {
    await page.locator('input[type=checkbox][value="' + f + '"]').check();
    if (f !== 'amount')
      await page.getByLabel(new RegExp(f + '(类型| type)')).selectOption('integer');
  }
  await page.getByLabel(/seq · (粒度键|Key)/).check();
  await command(page, /添加来源|Add source/).click();
  const panel = page.getByTestId('preparation'),
    form = panel.getByTestId('step-form');
  const apply = () => form.getByRole('button', { name: /应用步骤|Apply step/ }).click();
  await panel.getByTestId('exchange-toggle').check();
  for (const [op, value] of [
    ['gt', '10'],
    ['lt', '2000'],
  ]) {
    await panel.getByTestId('add-filter').click();
    await form.getByLabel(/处理方式|Operation/).selectOption(op);
    await form.getByLabel(/处理字段|Input field/).selectOption('seq');
    await form.getByLabel(/处理值|Value/).fill(value);
    await apply();
  }
  await panel.getByTestId('add-sort').click();
  await form.getByLabel(/排序字段|Sort field/).selectOption('seq');
  await form.getByLabel(/排序方向|Direction/).selectOption('desc');
  await apply();
  await panel.getByTestId('add-dedupe').click();
  await form.locator('input[value="bucket"]').check();
  await apply();
  const first = await quality(page, 30000);
  expect(first.exchange).toMatchObject({
    partitions: 3,
    reused: 0,
    sqlOperators: 4,
    sqlStatements: 2,
    materialized: false,
  });
  expect(first.stages.map((s: { output: number }) => s.output)).toEqual([
    1536, 1526, 1526, 1526, 4,
  ]);
  expect(first.sample.map((r: { seq: number }) => r.seq)).toEqual([1536, 1535, 1534, 1533]);
  await publishData(page, 1);
  const read = async () =>
    (await (await request.get(catalogApi + '/' + code + '/1/check', { timeout: 30000 })).json())
      .data;
  const second = await read();
  expect(second.exchange).toMatchObject({ reused: 3, materialized: true });
  await create(2);
  const changed = await quality(page, 30000);
  expect(changed.exchange).toMatchObject({ partitions: 4, reused: 3, materialized: false });
  expect(changed.sample[0].seq).toBe(1537);
  await expect(panel.getByTestId('exchange-plan')).toContainText('3/4');
  await panel.screenshot({ path: test.info().outputPath('exchange.png') });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const measure = saved.measures.find((m: { label: string }) => m.label === 'amount');
    expect((await post(request, preview(pid), {})).totals[measure.id]).toBe(6142);
    await expect(page.getByTestId('sealed-preview')).toContainText(/1,?537/);
  }
};

export const checkDP05Join960OrdersTo1920Details: Scenario = async ({ request }) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 1,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const source = async (detail: boolean) => {
    const queryCode = id();
    const cols = detail ? ['seq', 'parentkey', 'amount'] : ['seq', 'regionkey', 'bucket', 'amount'];
    const expr = detail ? '((i+1)/2) AS parentkey' : '((i/2)%2) AS regionkey, (i%2) AS bucket';
    await post(request, '/api/meta/named-queries', {
      code: queryCode,
      title: queryCode,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      fromSql:
        'SELECT pid,i AS seq,' +
        expr +
        ',e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,' +
        (detail ? 1920 : 960) +
        ") AS series(i) WHERE e2et_order_title = '" +
        code +
        "'",
      fields: cols.map((fieldCode) => ({
        fieldCode,
        columnExpr: fieldCode,
        dataType: 'number',
        operators: ['eq'],
        sortable: true,
      })),
    });
    const doc = block({ kind: 'namedQuery', queryCode, args: [] }, 'seq', 'amount');
    doc.datasets[0].fields = cols.map((id) => ({
      id,
      label: id,
      type: id === 'amount' ? 'decimal' : 'integer',
      nullable: false,
    }));
    return doc;
  };
  const document = await source(false);
  const child = (await source(true)).datasets[0];
  child.id = 'lines';
  document.datasets.push(child);
  document.measures.push({ ...document.measures[0], dataset: 'lines', id: 'paid', label: 'Paid' });
  const recipe = {
    document,
    joins: [
      {
        dataset: 'lines',
        keys: [{ master: 'seq', detail: 'parentkey' }],
        unique: false,
        rejectOrphans: true,
        fillZero: false,
      },
    ],
    steps: [
      {
        kind: 'calculate',
        id: 'net',
        label: 'Net',
        expr: {
          kind: 'binary',
          op: 'add',
          left: { kind: 'measure', measure: 'amount' },
          right: { kind: 'measure', measure: 'paid' },
        },
      },
      {
        kind: 'pivot',
        keys: ['regionkey'],
        axis: 'bucket',
        field: 'net',
        op: 'sum',
        columns: [
          { id: 'even', value: '0' },
          { id: 'odd', value: '1' },
        ],
      },
      { kind: 'sort', field: 'regionkey', direction: 'asc' },
    ],
  };
  const local = await post(request, catalogApi + '/preflight', recipe);
  const distributed = await post(request, catalogApi + '/preflight', {
    ...recipe,
    distributed: true,
  });
  expect(distributed.quality[0]).toMatchObject({ matched: 960, orphans: 0 });
  expect(distributed.exchange.partitions).toBe(2);
  expect(distributed.sample).toEqual(local.sample);
  expect(distributed.sample).toEqual([
    { regionkey: 0, even: 720, odd: 720 },
    { regionkey: 1, even: 720, odd: 720 },
  ]);
};

export const checkCGP01ProcessedSharedDataExpandsTwoLevels: Scenario = async ({
  request,
  page,
}) => {
  test.setTimeout(160000);
  await page.setViewportSize({ width: 1580, height: 1260 });
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 3,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const keys = ['area', 'rep', 'period', 'channel'];
  const cols = ['seq', ...keys, 'amount'];
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,i AS seq,CASE WHEN i%2=0 THEN '华东' ELSE '华南' END AS area,CASE WHEN (i/2)%2=0 THEN '一组' ELSE '二组' END AS rep,2025+((i/4)%2) AS period,CASE WHEN (i/8)%2=0 THEN '线上' ELSE '门店' END AS channel,e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,960) AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: cols.map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: ['seq', 'period', 'amount'].includes(fieldCode) ? 'number' : 'string',
      operators: ['eq'],
      sortable: true,
    })),
  });
  const document = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'seq', 'amount');
  document.title = '区域销售分析';
  document.datasets[0].fields = cols.map((id) => ({
    id,
    label:
      ({ area: '区域', rep: '销售组', period: '年度', channel: '渠道' } as Record<string, string>)[
        id
      ] ?? id,
    type: id === 'amount' ? 'decimal' : ['seq', 'period'].includes(id) ? 'integer' : 'string',
    nullable: false,
  }));
  const recipe = {
    document,
    joins: [],
    distributed: true,
    steps: [
      { kind: 'filter', field: 'seq', op: 'gt', value: '0' },
      {
        kind: 'group',
        keys,
        metrics: [{ op: 'sum', field: 'amount', id: 'revenue', label: '销售额' }],
      },
    ],
  };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /生成自由表格|Create CellGrid/).click();
  const pro = page.getByTestId('professional');
  await command(page, /业务模板|Business templates/).click();
  const wizard = pro.getByTestId('grid-templates');
  await wizard.getByRole('button', { name: /\+ 行维度|Row dimension/ }).click();
  await wizard.getByRole('button', { name: /\+ 列维度|Column dimension/ }).click();
  for (const [i, key] of keys.entries())
    await wizard
      .getByLabel((i < 2 ? '行维度' : '列维度') + (1 + (i % 2)), { exact: true })
      .selectOption(key);
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('revenue');
  await wizard.screenshot({ path: test.info().outputPath('blueprint.png') });
  await command(page, /应用到画布|Apply to canvas/).click();
  const graph = page.getByTestId('parent-graph');
  for (const address of ['A4', 'B4', 'C2', 'C3']) await expect(graph).toContainText(address);
  const slot = (address: string) => page.locator('[data-slot="' + address + '"]');
  await command(page, /点选左侧父格|Pick row parent/).click();
  await slot('A4').click();
  await expect(graph).not.toContainText('B4');
  await command(page, /点选左侧父格|Pick row parent/).click();
  await slot('B4').click();
  await expect(graph).toContainText('B4');
  await page.getByTestId('grid-editor').screenshot({ path: test.info().outputPath('parents.png') });
  await slot('D5').click();
  await command(page, /公式助手|Formula assistant/).click();
  await pro.getByRole('button', { name: /^SUM\b/ }).click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await expect(bar).toHaveValue('=SUM()');
  await slot('C4').click();
  await expect(bar).toHaveValue('=SUM(C4)');
  await bar.press('F4');
  await expect(bar).toHaveValue('=SUM($C$4)');
  await pro.screenshot({ path: test.info().outputPath('formula.png') });
  await bar.press('Enter');
  await command(page, /打印排版|Print layout/).click();
  await pro.getByRole('button', { name: /页眉 · 靠左|Header · Left/ }).click();
  await pro.getByLabel(/页眉1内容|Header1 content/).selectOption('text');
  await pro.getByLabel(/页眉1文本|Header1 text/).fill('销售核对表');
  await pro.screenshot({ path: test.info().outputPath('bands.png') });
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const pid = page.url().split('/').pop()!;
  await page.reload();
  await expect(slot('D5')).toHaveText('=SUM($C$4)', { timeout: 20000 });
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(saved.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
  const cells = saved.layout.cells;
  const at = (r: number, c: number) =>
    cells.find(
      (cell: { row: string; column: string }) =>
        cell.row === saved.layout.rows[r].id && cell.column === saved.layout.columns[c].id,
    );
  const values = (await post(request, preview(pid), {})).instances;
  const numbers = (r: number, c: number) =>
    values
      .filter((v: { id: string }) => v.id === at(r, c).id)
      .map((v: { value: string }) => Number(v.value));
  expect(numbers(3, 2)).toEqual(Array(16).fill(180));
  expect(numbers(4, 2)).toEqual(Array(4).fill(720));
  expect(numbers(3, 3)).toEqual(Array(4).fill(720));
  expect(numbers(4, 3)).toEqual([2880]);
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText(/2,?880/);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  await expect(sheet).toContainText('销售核对表');
  await expect(sheet).toContainText(/2,?880/);
  await sheet.screenshot({ path: test.info().outputPath('sales.png') });
  for (const format of ['pdf', 'xlsx']) {
    const delivery = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const file = await delivery;
    const path = test.info().outputPath('sales.' + format);
    await file.saveAs(path);
    if (format === 'pdf') {
      const { execFileSync } = await import('node:child_process');
      expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })).toMatch(
        /2,?880/,
      );
    } else {
      const XLSX = await import('xlsx');
      const book = XLSX.read(readFileSync(path), { type: 'buffer' });
      expect(Object.values(book.Sheets[book.SheetNames[0]]).some((c) => c?.v === 2880)).toBe(true);
    }
  }
};

export const checkCGP02LedgerAndBudgetTemplatesPreserveBindings: Scenario = async ({
  request,
  page,
}) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 3,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const fields = ['branch', 'actual', 'budget'];
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,i AS branch,i*e2et_order_amount AS actual,(i-1)*5 AS budget FROM mt_e2et_order CROSS JOIN generate_series(1,5) AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: fields.map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: 'number',
      operators: ['eq'],
      sortable: true,
    })),
  });
  const document = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'branch', 'actual');
  document.title = '门店预算执行表';
  document.datasets[0].fields = fields.map((id) => ({
    id,
    label:
      ({ branch: '门店', actual: '实际销售', budget: '预算金额' } as Record<string, string>)[id] ??
      id,
    type: id === 'branch' ? 'integer' : 'decimal',
    nullable: false,
  }));
  const recipe = { document, joins: [], steps: [] };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /生成自由表格|Create CellGrid/).click();
  const wizard = page.getByTestId('grid-templates');
  const panel = page.getByTestId('paper-panel');
  const slot = (address: string) => page.locator('[data-slot="' + address + '"]');
  await command(page, /业务模板|Business templates/).click();
  await wizard.getByRole('button', { name: /分组台账|Grouped ledger/ }).click();
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('actual');
  await command(page, /应用到画布|Apply to canvas/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '2');
  await command(page, /打印排版|Print layout/).click();
  await command(page, /行后分页|Break after row/).click();
  await expect(page.getByTestId('print-bands')).toContainText(/分页位置 3|Breaks 3/);
  await command(page, /移除分页符|Remove page break/).click();
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByTestId('paper-sheet')).toContainText('45');
  await command(page, /业务模板|Business templates/).click();
  await wizard.getByRole('button', { name: /预算执行表|Budget tracking/ }).click();
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('actual');
  await wizard.getByLabel(/预算值字段|Budget field/).selectOption('budget');
  await command(page, /应用到画布|Apply to canvas/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '5');
  await command(page, /^撤销$|^Undo$/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '2');
  await command(page, /^重做$|^Redo$/).click();
  await slot('D3').click();
  await command(page, /公式助手|Formula assistant/).click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('=');
  await page
    .getByTestId('formula-help')
    .getByRole('button', { name: /^SUM\b/ })
    .click();
  await slot('B3').click();
  await slot('C3').click({ modifiers: ['Shift'] });
  await expect(bar).toHaveValue('=SUM(B3:C3)');
  await bar.press('Escape');
  await expect(bar).toHaveValue('=B3-C3');
  await panel.getByLabel(/每页数据行|Rows per page/).fill('3');
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  await page.reload();
  await panel.locator('summary').click({ timeout: 20000 });
  await expect(panel.getByLabel(/每页数据行|Rows per page/)).toHaveValue('3');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(2);
  for (const i of [0, 1]) await expect(sheets.nth(i)).toContainText(/达成率|Attainment/);
  await expect(sheets.first()).toContainText('0.0%');
  await expect(sheets.last()).toContainText('90.0%');
  await sheets.last().screenshot({ path: test.info().outputPath('budget.png') });
};

export const checkCX02ConfigureAVersionedChildInNested: Scenario = async ({ request, page }) => {
  await page.setViewportSize({ width: 1680, height: 1260 });
  const { doc } = await seed(request, request, true);
  const target = doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail');
  const expected = target.content;
  doc.layout.cells = doc.layout.cells.filter((c: { id: string }) => c.id !== 'orderDetail');
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const row = doc.layout.rows.findIndex((r: { id: string }) => r.id === target.row) + 1;
  const grid = page.getByTestId('grid-editor');
  await grid.locator('[data-slot="C' + row + '"]').click({ timeout: 30000 });
  await command(page, /嵌套子报表|Nested report/).click();
  const child = grid.getByTestId('child-editor');
  await child.getByLabel(/子报表编码|Child report code/).fill(expected.reportCode);
  await child.getByLabel(/关联数据集|Related dataset/).selectOption('orders');
  for (const entry of expected.bindings) {
    const field = entry.field
      ? doc.datasets
          .find((d: { id: string }) => d.id === doc.layout.dataset)
          .fields.find((f: { id: string }) => f.id === entry.field)
      : doc.parameters.find((p: { id: string }) => p.id === entry.param);
    await child.getByLabel('子参数 ' + field.label, { exact: true }).fill(entry.parameter);
  }
  await child.screenshot({ path: test.info().outputPath('bindings.png') });
  await child.getByRole('button', { name: /绑定子报表|Bind subreport/ }).click();
  await expect(grid.locator('[data-slot="C' + row + '"]')).toHaveText(/子报表|Subreport/);
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  const response = page.waitForResponse(
    (r) =>
      r.url().includes('/api/report-definitions/' + pid) &&
      ['PUT', 'PATCH', 'POST'].includes(r.request().method()),
  );
  await command(page, /保存报表|Save report/).click();
  expect((await response).ok()).toBeTruthy();
  await page.reload();
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  const bound = saved.layout.cells.find(
    (c: { content: { kind: string } }) => c.content.kind === 'subreport',
  );
  expect(bound.content).toMatchObject({
    ...expected,
    bindings: expect.arrayContaining(expected.bindings),
  });
  const plan = await post(request, '/api/report-definitions/paper', {
    trial: { code: id(), dsl: saved, parameters: {} },
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  });
  const children = plan.pages.flatMap((p: { lines: { boxes: { id: string; raw: string }[] }[] }) =>
    p.lines.flatMap((line) => line.boxes.filter((b) => b.id === bound.id)),
  );
  expect(children).toHaveLength(4);
  expect(children.filter((box: { raw: string }) => box.raw.includes('325'))).toHaveLength(1);
  expect(children[0].raw).toContain('125');
  expect(children[0].raw).toContain('200');
  const panel = grid.getByTestId('paper-panel');
  await panel.locator('summary').click({ timeout: 20000 });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByTestId('paper-sheet').first()).toContainText('325');
  await panel
    .getByTestId('paper-sheet')
    .first()
    .screenshot({ path: test.info().outputPath('child.png') });
};
