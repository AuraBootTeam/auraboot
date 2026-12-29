import { test, expect, type APIRequestContext } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  post,
  save,
  preview,
  actor,
  command,
  orderEntry,
  entryApi,
  publishEntry,
  budgetEntry,
  linkedEntry,
} from './report-dataset-support';

export const checkFE06PreserveARealWorkflowDraftAcross: Scenario = async ({ request }) => {
  const step = process.env.REPORT_RECOVERY_STEP;
  const receipt = process.env.REPORT_RECOVERY_FILE!;
  const port = '/api/approval-access';
  const access = await (await request.get(port)).json();
  expect(access.data.available).toBe(step !== 'offline');
  if (step === 'seed') {
    const code = 'rpa_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const processKey = code + '_review';
    const def = await post(request, port + '/templates/create', {
      processKey,
      template: 'starter-review',
      processName: '预算复核',
    });
    await post(request, port + '/templates/deploy', { pid: def.pid, processKey });
    const doc = orderEntry(code, true);
    doc.fill.workflowKey = processKey;
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const rows = {
      main: [{ key: 'east', values: { e2et_order_remark: '工程部', e2et_order_amount: 4500 } }],
    };
    const base = { pid, generation: 1, revision: 1, period: '2026-10' };
    const draft = await post(request, entryApi, {
      ...base,
      action: 'SAVE',
      rows,
      expected: 0,
      requestId: randomUUID(),
    });
    writeFileSync(
      receipt,
      JSON.stringify({
        base,
        rows,
        id: draft.current.id,
        requestId: randomUUID(),
        binding: { pid: def.pid, processKey },
      }),
      { flag: 'wx', mode: 0o600 },
    );
    return;
  }
  const { base, rows, id: entry, requestId, binding } = JSON.parse(readFileSync(receipt, 'utf8'));
  const submit = { ...base, id: entry, action: 'SUBMIT', rows, expected: 1, requestId };
  if (step === 'offline') {
    expect((await request.get(port + '/catalog')).status()).toBe(503);
    expect((await request.post(entryApi, { data: submit })).status()).toBe(403);
    const draft = await post(request, entryApi, {
      ...base,
      id: entry,
      action: 'OPEN',
      requestId: randomUUID(),
      expected: 0,
    });
    expect(draft.current).toMatchObject({ state: 'DRAFT', revision: 1, id: entry });
    expect(draft.workflowInstance).toBeFalsy();
    return;
  }
  expect(step).toBe('recover');
  const submitted = await post(request, entryApi, submit);
  expect(submitted.current.state).toBe('PENDING');
  expect(submitted.workflowInstance).toBeTruthy();
  expect((await post(request, entryApi, submit)).workflowInstance).toBe(submitted.workflowInstance);
  await post(request, entryApi, {
    ...base,
    id: entry,
    action: 'WITHDRAW',
    expected: 2,
    requestId: randomUUID(),
  });
  await post(request, port + '/templates/undeploy', binding);
  await post(request, port + '/templates/remove', binding);
};

export const checkFE01CorePostsANativeBudgetWithout: Scenario = async ({ page, request }) => {
  const code = id();
  const { pid } = await save(request, code, budgetEntry(code, false));
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const receipt = await post(request, entryApi, {
    pid,
    generation: 1,
    revision: 1,
    period: '2026-10',
    action: 'SUBMIT',
    expected: 0,
    requestId: randomUUID(),
    rows: {
      main: ['项目一部', '项目二部', '工程管理部'].map((region, i) => ({
        key: 'r' + i,
        values: { e2et_order_remark: region, e2et_order_amount: [32000, 18000, 45000][i] },
      })),
    },
  });
  expect(receipt.current.state).toBe('POSTED');
  expect(receipt.workflowInstance).toBeFalsy();
  await page.goto('/reports/view/' + pid);
  const entry = page.getByTestId('report-entry');
  await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 20000 });
  await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await entry.screenshot({ path: test.info().outputPath('budget-posted.png') });
};

export const checkFE06CoreRetainsAMissingWorkflowBinding: Scenario = async ({ page, request }) => {
  const access = await request.get('/api/approval-access');
  expect((await access.json()).data.available).toBe(false);
  const code = id();
  const doc = budgetEntry(code, true);
  doc.title = '项目预算填报';
  doc.fill.workflowKey = 'assigned_review';
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const invoke = (action: string, expected: number) => ({
    pid,
    generation: 1,
    revision: 1,
    period: '2026-10',
    action,
    expected,
    requestId: randomUUID(),
    ...(action === 'OPEN'
      ? {}
      : {
          rows: {
            main: [
              { key: 'east', values: { e2et_order_remark: '项目一部', e2et_order_amount: 8200 } },
            ],
          },
        }),
  });
  const saved = await post(request, entryApi, invoke('SAVE', 0));
  expect(saved.current.revision).toBe(1);
  const denied = await request.post(entryApi, { data: invoke('SUBMIT', 1) });
  expect(denied.status()).toBe(403);
  expect(await denied.text()).toContain('ENTRY_WORKFLOW_DENIED');
  const reopened = await post(request, entryApi, invoke('OPEN', 0));
  expect(reopened.current.state).toBe('DRAFT');
  expect(reopened.current.revision).toBe(1);
  expect(reopened.workflowInstance).toBeFalsy();
  await page.goto('/report-designer/' + pid);
  const form = page.getByTestId('entry-designer');
  await form.locator('summary').click({ timeout: 25000 });
  await expect(form).toContainText(/已保留原流程绑定|Binding retained/);
  await expect(form.getByLabel(/审批流程|Approval workflow/)).toHaveValue('assigned_review');
  await expect(
    form.getByRole('button', { name: /加载已部署流程|Load deployed workflows/ }),
  ).toHaveCount(0);
  await form.screenshot({ path: test.info().outputPath('binding-retained.png') });
};

export const checkFE01SubmitApprovedModelFieldsOnceReject: Scenario = async ({ request }) => {
  const { cmd, code } = await publishEntry(request);
  const invoke = (action: string, expected: number, rows?: unknown) => ({
    ...cmd,
    action,
    expected,
    rows,
    requestId: randomUUID(),
  });
  const open = await post(request, entryApi, invoke('OPEN', 0));
  expect(open.submit).toBe(true);
  const row = (key: string, n: number) => ({
    key,
    values: { e2et_order_remark: key, e2et_order_amount: n },
  });
  const rows = { main: [row('East', 300), row('West', 120)] };
  const saved = await post(request, entryApi, invoke('SAVE', 0, rows));
  expect(saved.current.revision).toBe(1);
  const reject = async (data: unknown, status: number, reason: string) => {
    const res = await request.post(entryApi, { data });
    expect(res.status()).toBe(status);
    expect(await res.text()).toContain(reason);
  };
  await reject(invoke('SAVE', 0, rows), 409, 'ENTRY_REVISION');
  await reject(
    invoke('SUBMIT', 1, { main: [row('East', 100), row('West', -1)] }),
    422,
    'RANGE/1/2/2',
  );
  await reject(
    invoke('SUBMIT', 1, { main: [{ key: 'x', values: { tenant_id: 0 } }] }),
    422,
    'ENTRY_KEYS',
  );
  const submit = invoke('SUBMIT', 1, rows);
  const posted = await post(request, entryApi, submit);
  expect(posted.current.state).toBe('POSTED');
  expect((await post(request, entryApi, submit)).current.revision).toBe(2);
  const actual = async () => {
    const result = await post(request, preview(cmd.pid), {});
    return result.instances
      .filter((i: { id: string }) => i.id === open.form.config.tables[0].columns[0].cell)
      .map((i: { value: string }) => i.value)
      .sort();
  };
  expect(await actual()).toEqual(['East', 'West']);
  await post(request, entryApi, invoke('REOPEN', 2));
  const corrected = await post(
    request,
    entryApi,
    invoke('SUBMIT', 3, { main: [row('East', 200), row('North', 80)] }),
  );
  expect(corrected.current.revision).toBe(4);
  expect(await actual()).toEqual(['East', 'North']);
  await post(request, entryApi, invoke('LOCK', 0));
  await reject(invoke('REOPEN', 4), 409, 'ENTRY_LOCKED');
  await post(request, entryApi, invoke('UNLOCK', 0));
  expect((await post(request, entryApi, invoke('OPEN', 0))).history).toHaveLength(6);
  expect(code).toBeTruthy();
};

export const checkFE02AuthorAnEntryGridAndPaste: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1560, height: 1150 });
  const code = id(),
    doc = orderEntry(code);
  delete doc.fill;
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const form = page.getByTestId('entry-designer');
  await form.locator('summary').click({ timeout: 25000 });
  await form.getByRole('button', { name: /添加填报区|Add entry area/ }).click();
  await form.getByLabel(/填报区标题|Area title/).fill('区域预算');
  await form.getByLabel(/唯一字段|Unique field/).selectOption('e2et_order_remark');
  const field = (s: string) => form.locator('[data-entry-field="e2et_order_' + s + '"]');
  await field('remark')
    .getByRole('button', { name: /绑定 |Bind / })
    .click();
  await field('amount')
    .getByLabel(/必填|Required/)
    .check();
  const min = field('amount').getByLabel(/下限|Min/);
  await min.fill('0');
  await min.blur();
  for (const [key, value] of Object.entries({
    title: code,
    type: 'normal',
    status: 'draft',
  }))
    await field(key)
      .getByLabel(/默认值|Default/)
      .fill(value);
  const urgent = field('urgent').getByLabel(/默认值|Default/);
  await urgent.selectOption('false');
  await expect(urgent.locator('option:checked')).toHaveText(/^(否|No)$/);
  await field('type')
    .getByLabel(/候选列表|Allowed choices/)
    .fill('normal');
  await field('type')
    .getByLabel(/候选列表|Allowed choices/)
    .blur();
  await form.screenshot({ path: test.info().outputPath('entry-design.png') });
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
    )
    .toBe(2);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 2,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const entry = page.getByTestId('report-entry');
  const open = async () => {
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await expect(entry).toContainText('区域预算');
  };
  await open();
  await entry.getByLabel('区域 1').evaluate((node) => {
    const data = new DataTransfer();
    data.setData('text/plain', '华东\t125\n华北\t-5');
    // Firefox drops the supplied DataTransfer in synthetic ClipboardEvent constructors.
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: data });
    node.dispatchEvent(paste);
  });
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('-5');
  await expect(entry.getByRole('alert')).toContainText(/2.*订单总额/);
  await expect(entry.getByLabel('订单总额 2')).toHaveAttribute('aria-invalid', 'true');
  await entry.getByRole('button', { name: /返回错误位置|Return to error/ }).click();
  await expect(entry.getByLabel('订单总额 2')).toBeFocused();
  await entry.screenshot({ path: test.info().outputPath('correction.png') });
  await entry.getByLabel('订单总额 2').fill('200');
  const XLSX = await import('xlsx'),
    book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['订单标题', '区域', '订单总额', '单据状态', '订单类型', '加急'],
      [code, '西南', 35, 'draft', 'normal', false],
    ]),
    '预算',
  );
  const upload = async (file: typeof book) =>
    entry.locator('input[type=file]:not([data-testid=entry-workbook])').setInputFiles({
      name: 'budget.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: XLSX.write(file, { type: 'buffer', bookType: 'xlsx', compression: true }),
    });
  const worksheet = book.Sheets['预算'];
  const amount = worksheet.C2;
  worksheet.C2 = { t: 'n', f: '1+1', v: 2 };
  await upload(book);
  await expect(entry.getByRole('alert')).toContainText(/预算!C2.*(公式|formula)/);
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await expect(entry.getByLabel('区域 3')).toHaveCount(0);
  worksheet.C2 = amount;
  const original = worksheet.B1;
  worksheet.B1 = { t: 's', v: 'Incorrect' };
  await upload(book);
  await expect(entry.getByRole('alert')).toContainText(/预算!B1.*区域/);
  worksheet.B1 = original;
  const oversized = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    oversized,
    XLSX.utils.aoa_to_sheet([
      ['订单标题', '区域', '订单总额', '单据状态', '订单类型', '加急'],
      ...Array.from({ length: 299 }, () => [code, '西南', 35, 'draft', 'normal', false]),
    ]),
    '批量预算',
  );
  await upload(oversized);
  await expect(entry.getByRole('alert')).toContainText(/批量预算!A300.*298/);
  await expect(entry.getByLabel('区域 3')).toHaveCount(0);
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await entry.screenshot({ path: test.info().outputPath('import-rejected.png') });
  await upload(book);
  await expect(entry.getByLabel('区域 3')).toHaveValue('西南');
  await entry.getByRole('button', { name: /暂存|Save draft/ }).click();
  await expect(entry.getByRole('status')).toContainText('v1');
  await page.reload();
  await open();
  await expect(entry.getByLabel('区域 3')).toHaveValue('西南');
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await entry.screenshot({ path: test.info().outputPath('entry-posted.png') });
  expect(
    (await post(request, preview(pid), {})).instances.map((x: { value: string }) => x.value).sort(),
  ).toEqual(['华东', '华北', '西南'].sort());
};

export const checkFE08EditIrregularMergedEntrySlotsAnd: Scenario = async ({ request, page }) => {
  const code = id(),
    doc = orderEntry(code);
  const layout = doc.layout;
  const slot = (id: string, r: number, c: number, text: string) => ({
    id,
    row: layout.rows[r].id,
    column: layout.columns[c].id,
    content: { kind: 'text', text },
    scope: { left: { mode: 'none' }, top: { mode: 'none' } },
  });
  layout.cells.push(slot('heading', 0, 1, 'Sales budget'), slot('totalField', 2, 2, 'Amount'));
  layout.merges = [
    { anchor: 'heading', rowSpan: 1, columnSpan: 3 },
    { anchor: 'totalField', rowSpan: 2, columnSpan: 2 },
  ];
  doc.fill.tables[0].columns[1].cell = 'totalField';
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const entry = page.getByTestId('report-entry');
  const open = async () => {
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-09', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await entry.getByRole('button', { name: /按原位填报|Use template layout/ }).click();
  };
  await open();
  const canvas = entry.getByTestId('entry-canvas');
  await expect(canvas).toContainText('Sales budget');
  const merged = canvas.locator('[data-address="C3"]');
  await expect(merged).toHaveCSS('grid-column-end', 'span 2');
  await expect(merged).toHaveCSS('grid-row-end', 'span 2');
  await canvas.locator('[data-address="A1"] input').fill('East');
  await merged.getByRole('spinbutton').fill('-1');
  await entry.getByRole('button', { name: /新增明细行|Add detail row/ }).click();
  await canvas.locator('[data-address="A1"] input').fill('West');
  await merged.getByRole('spinbutton').fill('200');
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('alert')).toContainText(/1.*订单总额/);
  await expect(merged.getByRole('spinbutton')).toBeFocused();
  await merged.getByRole('spinbutton').fill('125');
  await entry.getByRole('button', { name: /切换到明细表|Show table/ }).click();
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await entry.getByRole('button', { name: /暂存|Save draft/ }).click();
  await expect(entry.getByRole('status')).toContainText('v1');
  await page.reload();
  await open();
  await expect(merged.getByRole('spinbutton')).toHaveValue('125');
  await entry.getByLabel(/当前记录|Current record/).selectOption('1');
  await expect(merged.getByRole('spinbutton')).toHaveValue('200');
  await entry.screenshot({ path: test.info().outputPath('entry-canvas.png') });
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await expect(merged.getByRole('spinbutton')).toBeDisabled();
};

export const checkFE10RecheckFieldMasksAndRowScope: Scenario = async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(120000);
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const { cmd } = await publishEntry(request, true);
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'e2et.order.manage',
    'model.e2et_order.create',
  ];
  const author = await actor(page, browser, [...grants, 'report.fill.submit'], 'all', false);
  const reviewer = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
  const owner = author.page.request,
    client = reviewer.page.request;
  const path = '/api/field-mask/config',
    modelCode = 'e2et_order',
    fieldCode = 'e2et_order_amount';
  const existing = async () =>
    (await (await request.get(path + '?modelCode=' + modelCode)).json()).data.filter(
      (r: { fieldCode: string }) => r.fieldCode === fieldCode,
    );
  const marker = id();
  const rows = {
    main: [{ key: 'east', values: { e2et_order_remark: marker, e2et_order_amount: 128.75 } }],
  };
  const send = (action: string, expected: number, key?: string) => ({
    ...cmd,
    action,
    expected,
    id: key,
    requestId: randomUUID(),
    ...(['SAVE', 'SUBMIT'].includes(action) ? { rows } : {}),
  });
  const denied = async (api: APIRequestContext, data: unknown, reason: string) => {
    const res = await api.post(entryApi, { data });
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain(reason);
    expect(await res.text()).not.toContain(marker);
    expect((await res.json()).data).toBeFalsy();
  };
  const masked = async (check: () => Promise<void>) => {
    expect(await existing()).toEqual([]);
    const mask = await post(request, path, {
      modelCode,
      fieldCode,
      maskType: 'FULL',
      enabled: true,
      applyToList: false,
      applyToDetail: true,
      applyToExport: false,
      replacementChar: '*',
    });
    try {
      await check();
    } finally {
      expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
      expect(await existing()).toEqual([]);
    }
  };
  try {
    const save = send('SAVE', 0);
    const draft = await post(owner, entryApi, save);
    const key = draft.current.id;
    const open = () => send('OPEN', 0, key);
    const submit = send('SUBMIT', 1, key);
    await author.page.goto('/reports/view/' + cmd.pid);
    const panel = author.page.getByTestId('report-entry');
    await panel.getByLabel(/填报期间|Entry period/).fill(cmd.period, { timeout: 25000 });
    const openButton = panel.getByRole('button', { name: /打开填报|Open entry/ });
    await openButton.click();
    const amount = panel.getByLabel('订单总额 1');
    await expect(amount).toHaveValue('128.75');
    await masked(async () => {
      await panel.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
      await expect(panel.getByRole('alert')).toContainText(/已清空|cleared/);
      await expect(amount).toHaveCount(0);
      await expect(panel.getByRole('button', { name: /提交填报|Submit entry/ })).toHaveCount(0);
      await panel.screenshot({ path: test.info().outputPath('cleared.png') });
      await denied(owner, open(), 'ENTRY_FIELDS');
      await denied(owner, save, 'ENTRY_FIELDS');
      await denied(owner, submit, 'ENTRY_FIELDS');
    });
    await openButton.click();
    await expect(amount).toHaveValue('128.75');
    expect((await post(owner, entryApi, open())).current.revision).toBe(1);
    await post(owner, entryApi, submit);
    const approve = send('APPROVE', 2, key);
    await masked(async () => {
      await denied(client, open(), 'ENTRY_FIELDS');
      await denied(client, approve, 'ENTRY_FIELDS');
    });
    await post(client, entryApi, approve);
    const write = send('POST', 3, key);
    await masked(async () => {
      await denied(owner, write, 'ENTRY_FIELDS');
    });
    const policies = '/api/meta/data-permissions';
    const policy = await post(request, policies, {
      name: id(),
      modelCode,
      fieldCode,
      policyType: 'field_write',
      enabled: true,
      priority: 1,
    });
    const policyUrl = policies + '/' + policy.pid;
    try {
      await post(request, policyUrl + '/roles/' + author.rolePid, {});
      await denied(owner, write, 'ENTRY_FIELDS');
      expect((await post(client, entryApi, open())).current).toMatchObject({
        state: 'APPROVED',
        revision: 3,
      });
      const previewBefore = await post(request, preview(cmd.pid), {});
      expect(
        previewBefore.instances.some((cell: { value: string }) => cell.value === marker),
      ).toBeFalsy();
    } finally {
      const removed = await request.delete(policyUrl);
      expect(String((await removed.json()).code)).toMatch(/^(0|200)$/);
    }
    const posted = await post(owner, entryApi, write);
    expect(posted.current).toMatchObject({ state: 'POSTED', revision: 4 });
    expect((await post(client, entryApi, open())).rows).toEqual(posted.rows);
    const scope = async (scopeType: string) => {
      const res = await request.put(
        '/api/permissions/matrix/' + reviewer.rolePid + '/default-scope',
        { data: { scopeType } },
      );
      expect(String((await res.json()).code)).toBe('0');
    };
    await scope('self');
    await denied(client, open(), 'ENTRY_ROWS');
    await denied(client, approve, 'ENTRY_ROWS');
    expect((await post(owner, entryApi, open())).rows).toEqual(posted.rows);
    await scope('all');
    expect(
      (await post(client, entryApi, open())).history.map((e: { action: string }) => e.action),
    ).toEqual(['POST', 'APPROVE', 'SUBMIT', 'SAVE']);
  } finally {
    await reviewer.context.close();
    await author.context.close();
  }
};

export const checkFE03SeparateSubmitterAndReviewerRejectSelf: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const { cmd } = await publishEntry(request, true);
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'e2et.order.manage',
    'model.e2et_order.create',
  ];
  const reviewer = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
  const reader = await actor(page, browser, grants, 'all', false);
  try {
    const send = (action: string, expected: number, entry?: string) => ({
      ...cmd,
      action,
      expected,
      id: entry,
      requestId: randomUUID(),
      rows: {
        main: [{ key: 'east', values: { e2et_order_remark: '华东', e2et_order_amount: 120 } }],
      },
    });
    const submission = await post(request, entryApi, send('SUBMIT', 0));
    const key = submission.current.id;
    expect(submission.current.state).toBe('PENDING');
    expect((await request.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(403);
    expect(
      (await reader.page.request.post(entryApi, { data: send('OPEN', 0, key) })).status(),
    ).toBe(403);
    const client = reviewer.page.request;
    expect((await post(client, entryApi, send('REJECT', 1, key))).current.state).toBe('REJECTED');
    await post(request, entryApi, send('SUBMIT', 2, key));
    await post(request, entryApi, send('WITHDRAW', 3, key));
    await post(request, entryApi, send('SUBMIT', 4, key));
    expect((await post(client, entryApi, send('APPROVE', 5, key))).current.state).toBe('APPROVED');
    const posted = await post(request, entryApi, send('POST', 6, key));
    expect(posted.current.state).toBe('POSTED');
    expect(posted.history.map((h: { action: string }) => h.action)).toEqual([
      'POST',
      'APPROVE',
      'SUBMIT',
      'WITHDRAW',
      'SUBMIT',
      'REJECT',
      'SUBMIT',
    ]);
  } finally {
    await reader.context.close();
    await reviewer.context.close();
  }
};

export const checkFE04RollbackEarlierRowsWhenALater: Scenario = async ({ request }) => {
  const { code, cmd } = await publishEntry(request);
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  await db.connect();
  try {
    const rows = {
      main: ['East', 'West'].map((key, i) => ({
        key,
        values: { e2et_order_remark: key, e2et_order_amount: i ? '10000000000000000' : '250' },
      })),
    };
    const send = (action: string) =>
      request.post(entryApi, {
        data: { ...cmd, action, expected: 0, rows, requestId: randomUUID() },
      });
    const result = await send('SUBMIT');
    expect(result.status()).toBe(422);
    expect(await result.text()).toContain('ENTRY_BUSINESS/1/2');
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM mt_e2et_order WHERE e2et_order_title=$1', [
          code,
        ])
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM ab_report_entry WHERE report_pid=$1', [
          cmd.pid,
        ])
      ).rows[0].n,
    ).toBe(0);
    rows.main[1].values.e2et_order_amount = '200';
    const writes = await Promise.all([send('SAVE'), send('SAVE')]);
    expect(writes.map((w) => w.status()).sort()).toEqual([200, 409]);
  } finally {
    await db.end();
  }
};

export const checkFE05SubmitACustomerAndLinkedOrders: Scenario = async ({ request }) => {
  const code = id(),
    dsl = linkedEntry(code);
  const { pid } = await save(request, code, dsl);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const rows = {
    customers: [
      {
        key: 'a',
        values: { e2et_cust_code: code, e2et_cust_name: code, e2et_cust_region: 'north' },
      },
    ],
    main: [
      {
        key: 'e',
        values: { e2et_order_title: 'ignored', e2et_order_remark: 'East', e2et_order_amount: 35 },
      },
    ],
  };
  const data = (action: string, expected: number) => ({
    pid,
    generation: 1,
    revision: 1,
    period: '2026-09',
    action,
    expected,
    rows,
    requestId: randomUUID(),
  });
  const posted = await post(request, entryApi, data('SUBMIT', 0));
  expect(posted.rows.main[0].values.e2et_order_title).toBe(code);
  expect((await post(request, preview(pid), {})).instances[0].value).toBe('East');
  await post(request, entryApi, data('REOPEN', 1));
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const record = (
        await db.query('SELECT pid FROM mt_e2et_order WHERE e2et_order_title=$1', [code])
      ).rows[0];
      const response = await request.put('/api/dynamic/e2et_order/' + record.pid, {
        data: { e2et_order_amount: 42 },
      });
      expect(String((await response.json()).code)).toMatch(/^(0|200)$/);
      const conflict = await request.post(entryApi, { data: data('SUBMIT', 2) });
      expect(conflict.status()).toBe(409);
      expect(await conflict.text()).toContain('ENTRY_CHANGED');
      expect(
        Number(
          (await db.query('SELECT e2et_order_amount FROM mt_e2et_order WHERE pid=$1', [record.pid]))
            .rows[0].e2et_order_amount,
        ),
      ).toBe(42);
    } finally {
      await db.end();
    }
  }
};
