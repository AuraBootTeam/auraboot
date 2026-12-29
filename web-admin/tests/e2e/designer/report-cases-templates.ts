import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  type industryCases,
  id,
  load,
  post,
  save,
  preview,
  seed,
  block,
  actor,
  sealBlock,
  command,
  reconcileFiveFacts,
  orderEntry,
  entryApi,
  publishEntry,
  budgetEntry,
  portalApi,
  industryData,
  publishIndustry,
  physicalSource,
} from './report-dataset-support';

export const checkTM01DomainInstallCopyCompileSealCompare =
  (
    domain: (typeof industryCases)[number][0],
    a: string,
    x: number,
    b: string,
    y: number,
    op: (typeof industryCases)[number][6],
    total: number,
  ): Scenario =>
  async ({ page, request }) => {
    const [dimension, metric] = {
      finance: ['account', 'movement'],
      sales: ['region', 'revenue'],
      purchase: ['supplier', 'order_amount'],
      inventory: ['warehouse', 'quantity'],
      people: ['department', 'overtime'],
      project: ['project', 'progress'],
    }[domain];
    const modelCode = await physicalSource(
      request,
      domain,
      { [dimension]: 'string', [metric]: 'decimal' },
      [
        { [dimension]: a, [metric]: x },
        { [dimension]: b, [metric]: y },
      ],
    );
    const document = block(
      { kind: 'model', modelCode },
      modelCode + '_' + dimension,
      modelCode + '_' + metric,
    );
    document.title = domain;
    document.datasets[0].fields[0].label = dimension;
    document.datasets[0].fields[1].label = metric;
    const { code, market, open } = await publishIndustry(page, request, id(), document);
    await market.getByTestId('industry-' + domain).click();
    await expect(market).toContainText(a);
    await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
    const copy = market.getByTestId('installed-' + domain);
    await copy.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }).click();
    await command(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await command(page, /保存报表|Save report/).click();
    await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
    const pid = page.url().split('/').pop()!;
    const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    expect(saved.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
    expect(saved.measures[0].op).toBe(op);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(test.info().outputPath(domain + '.json'), JSON.stringify(saved, null, 2));
    await page.reload();
    const run = await sealBlock(page);
    const shown = page.getByTestId('sealed-preview');
    for (const text of [a, b, String(total)]) await expect(shown).toContainText(text);
    await page.emulateMedia({ media: 'print' });
    await shown
      .getByTestId('paper-sheet')
      .screenshot({ path: test.info().outputPath('print.png'), timeout: 8000 });
    await page.emulateMedia({ media: 'screen' });
    for (const format of ['pdf', 'xlsx']) {
      const res = await request.post(
        '/api/report-runs/' + run.runId + '/exports?format=' + format,
        { headers: { 'Idempotency-Key': id() } },
      );
      const job = (await res.json()).data.jobId;
      await expect
        .poll(
          async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
          { timeout: 30000 },
        )
        .toBe('SUCCEEDED');
      const artifact = await request.get('/api/report-artifacts/' + job + '/content');
      expect(artifact.status()).toBe(200);
      const bytes = await artifact.body();
      const path = test.info().outputPath(domain + '.' + format);
      writeFileSync(path, bytes);
      if (format === 'pdf') {
        const { execFileSync } = await import('node:child_process');
        const text = execFileSync('pdftotext', ['-layout', path, '-'], {
          encoding: 'utf8',
          timeout: 15000,
        });
        expect(text.split('\f').length - 1).toBe(run.pages);
        for (const term of [a, b, String(total)]) expect(text).toContain(term);
      } else {
        const XLSX = await import('xlsx');
        const book = XLSX.read(bytes, { type: 'buffer' });
        expect(book.SheetNames.length).toBe(run.pages);
        const values = book.SheetNames.flatMap((n) =>
          Object.values(book.Sheets[n]).map((c) => c.v),
        );
        expect(values).toContain(total);
      }
    }
    await open();
    await copy.getByRole('button', { name: /卸载模板|Uninstall template/ }).click();
    await expect(copy).toHaveCount(0);
    expect((await request.get('/api/report-definitions/' + pid)).ok()).toBeTruthy();
  };

export const checkAI01MatchSheetHeadersRejectUnknownFields: Scenario = async ({
  page,
  request,
}) => {
  const { market, code } = await industryData(page, request, [
    ['High', 115],
    ['East', 1],
    ['North', 1],
    ['West', 2],
    ['South', 3],
  ]);
  const guide = market.getByTestId('report-guide');
  const prompt = guide.getByLabel(/分析需求|Analysis request/);
  await prompt.fill('按 不存在的列 汇总 错误 图表');
  const suggest = guide.getByRole('button', { name: /生成建议并试算|Suggest and run trial/ });
  await suggest.click();
  await expect(guide.getByRole('alert')).toBeVisible();
  const xlsx = await import('xlsx'),
    book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(
    book,
    xlsx.utils.aoa_to_sheet([
      ['业务月报'],
      ['e2et_order_remark', 'e2et_order_amount'],
      ['fake', 999999],
    ]),
    'data',
  );
  await guide.getByLabel(/匹配 Excel 表头|Match Excel headers/).setInputFiles({
    name: 'trial.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }),
  });
  await expect(prompt).toHaveValue(/e2et_order_remark.*e2et_order_amount/);
  await suggest.click();
  const answer = guide.getByTestId('answer');
  await expect(answer).toContainText('High · 115');
  await guide.getByLabel(/问数|Ask/).fill('异常');
  await expect(answer).toContainText('High · 115');
  await expect(answer).not.toContainText('999999');
  await guide.getByLabel(/问数|Ask/).fill('原因');
  await expect(answer).toContainText(/证据不足|Insufficient/);
  await guide.getByRole('button', { name: /放弃建议|Discard suggestion/ }).click();
  await expect(guide.getByTestId('advice')).toHaveCount(0);
  await prompt.fill('按 e2et_order_remark 每笔均值 e2et_order_amount 表格');
  await suggest.click();
  await expect(guide.getByTestId('advice')).toContainText('SUM / COUNT(*)');
  await guide.getByLabel(/问数|Ask/).fill('合计');
  await expect(answer).toContainText('24.4');
  await guide.getByRole('button', { name: /确认使用草稿|Use this draft/ }).click();
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const pid = page.url().split('/').pop()!;
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(saved.datasets[0].source.code).toBe(code);
  expect(saved.measures.at(-1).kind).toBe('derived');
  await page.reload();
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText('24.4');
};

export const checkFE09AnnualBudgetRequiresDepartmentAndFinance: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'e2et.order.manage',
    'model.e2et_order.create',
    'bpm.process.execute',
  ];
  const owner = await actor(page, browser, [...grants, 'report.fill.submit'], 'all', false);
  const lead = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
  const finance = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
  try {
    const code = id();
    const create = (model: string, data: object) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const dept = await create('org_department', {
      org_dept_code: code,
      org_dept_name: 'Operating unit',
    });
    const position = await create('org_position', {
      org_pos_code: code,
      org_pos_name: code,
      org_pos_level: '1',
      org_pos_dept_id: dept.pid,
    });
    await create('org_employee', {
      org_emp_code: code,
      org_emp_name: 'Budget owner',
      org_emp_dept_id: dept.pid,
      org_emp_position_id: position.pid,
      org_emp_status: 'active',
      org_emp_type: 'human',
      org_emp_member_id: owner.memberPid,
      org_emp_user_id: owner.userPid,
    });
    const processKey = code + '_budget',
      root = '/api/bpm/process-definitions';
    const bpmnContent =
      '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:smart="http://smartengine.org/schema/process" targetNamespace="http://auraboot.com/bpm" id="def_' +
      code +
      '"><process id="' +
      processKey +
      '" name="Annual review" isExecutable="true"><startEvent id="start"/>' +
      '<userTask id="department" name="Department review" smart:assigneeType="user" smart:assigneeId="' +
      lead.userPid +
      '"/>' +
      '<userTask id="finance" name="Finance review" smart:assigneeType="user" smart:assigneeId="' +
      finance.userPid +
      '"/>' +
      '<endEvent id="end"/><sequenceFlow id="submit" sourceRef="start" targetRef="department"/><sequenceFlow id="forward" sourceRef="department" targetRef="finance"/><sequenceFlow id="confirm" sourceRef="finance" targetRef="end"/></process></definitions>';
    const flow = await post(request, root, { processKey, processName: code, bpmnContent });
    await post(request, root + '/' + flow.pid + '/deploy', {});
    const doc = orderEntry(code, true);
    doc.fill.workflowKey = processKey;
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const send = (action: string, expected: number, key?: string) => ({
      pid,
      revision: 1,
      generation: 1,
      period: '2027',
      requestId: randomUUID(),
      action,
      expected,
      id: key,
    });
    await post(request, entryApi, {
      ...send('DISPATCH', 0),
      dispatch: {
        employees: [code],
        due: '2027-06-30',
        dataset: 'main',
        field: 'e2et_order_amount',
      },
    });
    const client = owner.page.request;
    const submitted = await post(client, entryApi, {
      ...send('SUBMIT', 0),
      rows: {
        main: [{ key: 'row', values: { e2et_order_remark: code, e2et_order_amount: 81.25 } }],
      },
    });
    const key = submitted.current.id;
    async function open(p: Page) {
      await p.goto('/reports/view/' + pid);
      const panel = p.getByTestId('report-entry');
      await panel.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
      await panel.getByLabel(/填报期间|Entry period/).fill('2027');
      await panel.getByRole('button', { name: /打开填报|Open entry/ }).click();
      await panel
        .locator('nav button')
        .filter({ hasText: /待复核|Pending/ })
        .click();
      await expect(panel).toContainText(/待你审批|Assigned to you/);
      return panel;
    }
    const first = await open(lead.page);
    await first.getByLabel(/审批意见|Review comment/).fill('Department accepted');
    const sent = lead.page.waitForRequest(
      (r) =>
        r.url().endsWith(entryApi) &&
        r.method() === 'POST' &&
        r.postDataJSON().action === 'APPROVE',
    );
    await first.getByRole('button', { name: /复核通过|Approve/ }).click();
    await expect(first.getByRole('status')).toContainText('v2');
    await expect(first.getByRole('button', { name: /复核通过|Approve/ })).toBeDisabled();
    const accepted = (await sent).postDataJSON();
    const replay = await post(lead.page.request, entryApi, accepted);
    expect(replay.current).toMatchObject({ state: 'PENDING', revision: 2 });
    expect(replay.history.filter((h: { action: string }) => h.action === 'APPROVE')).toHaveLength(
      1,
    );
    expect(
      (
        await lead.page.request.post(entryApi, { data: { ...accepted, comment: 'altered' } })
      ).status(),
    ).toBe(409);
    const pending = await post(client, entryApi, send('OPEN', 2, key));
    expect(pending.current.state).toBe('PENDING');
    expect(pending.workflowInstance).toBe(submitted.workflowInstance);
    expect((await client.post(entryApi, { data: send('POST', 2, key) })).status()).toBe(409);
    expect((await request.post(entryApi, { data: send('SEAL', 1) })).status()).toBe(409);
    const final = await open(finance.page);
    await expect(final).toContainText('Department accepted');
    await expect(final.getByTestId('entry-approvals')).toContainText('1');
    await final.screenshot({ path: test.info().outputPath('finance.png') });
    await final.getByRole('button', { name: /复核通过|Approve/ }).click();
    await expect(final.getByRole('status')).toContainText(/待入账|Approved/);
    const done = await post(client, entryApi, send('POST', 3, key));
    expect(done.history.filter((h: { action: string }) => h.action === 'APPROVE')).toHaveLength(2);
    const seal = await post(request, entryApi, send('SEAL', 1));
    expect(seal.budget.sealed).toBe(true);
    expect(seal.budget.totals[0].amount).toBe('81.25');
  } finally {
    await owner.context.close();
    await lead.context.close();
    await finance.context.close();
  }
};

export const checkFE06BindAnAssignedWorkflowReturnResubmit: Scenario = async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(120000);
  const reviewer = await actor(
    page,
    browser,
    [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
      'report.fill.review',
      'bpm.process.execute',
    ],
    'all',
    false,
  );
  try {
    const code = id(),
      processKey = code + '_review',
      processName = '项目预算审批 · ' + new Date().toISOString().slice(5, 19).replace('T', ' '),
      root = '/api/bpm/process-definitions';
    const bpmnContent =
      '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:smart="http://smartengine.org/schema/process" targetNamespace="http://auraboot.com/bpm" id="def_' +
      code +
      '"><process id="' +
      processKey +
      '" name="Report review" isExecutable="true"><startEvent id="start"/><userTask id="approval" name="Review report draft" smart:assigneeType="user" smart:assigneeId="' +
      reviewer.userPid +
      '"/><endEvent id="end"/><sequenceFlow id="submit" sourceRef="start" targetRef="approval"/><sequenceFlow id="confirm" sourceRef="approval" targetRef="end"/></process></definitions>';

    const process = await post(request, root, { processKey, processName, bpmnContent });
    await post(request, root + '/' + process.pid + '/deploy', {});
    const { pid } = await save(request, code, budgetEntry(code, true));
    await page.goto('/report-designer/' + pid);
    const form = page.getByTestId('entry-designer');
    await form.locator('summary').click({ timeout: 25000 });
    await form.getByRole('button', { name: /加载已部署流程|Load deployed workflows/ }).click();
    await form.getByLabel(/审批流程|Approval workflow/).selectOption({ label: processName });
    await form.screenshot({ path: test.info().outputPath('workflow-bound.png') });
    await command(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await command(page, /保存报表|Save report/).click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
      )
      .toBe(2);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 2,
      expected: 0,
      role: '*',
    });
    const send = (action: string, expected: number, entry?: string) => ({
      pid,
      revision: 2,
      generation: 1,
      period: '2026-10',
      action,
      expected,
      id: entry,
      requestId: randomUUID(),
      rows: {
        main: [
          {
            key: 'east',
            values: { e2et_order_remark: '华东', e2et_order_amount: 120 + expected },
          },
        ],
      },
    });
    const first = send('SUBMIT', 0);
    const submission = await post(request, entryApi, first),
      key = submission.current.id;
    expect(submission.workflowInstance).toBeTruthy();
    expect((await post(request, entryApi, first)).workflowInstance).toBe(
      submission.workflowInstance,
    );
    const client = reviewer.page.request;
    const todo = async (instance: string) => {
      const tasks = (await (await client.get('/api/bpm/tasks/todo')).json()).data;
      const task = tasks.find(
        (x: { processInstanceId: string }) => x.processInstanceId === instance,
      );
      expect(task?.taskId).toBeTruthy();
      return task.taskId as string;
    };
    const original = await todo(submission.workflowInstance);
    const unrelated = await actor(
      page,
      browser,
      [
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'model.e2et_order.create',
        'report.fill.review',
        'bpm.process.execute',
      ],
      'all',
      false,
    );
    try {
      const forged = await unrelated.page.request.post(entryApi, {
        data: { ...send('APPROVE', 1, key), taskId: original },
      });
      expect([403, 409]).toContain(forged.status());
      expect(await todo(submission.workflowInstance)).toBe(original);
    } finally {
      await unrelated.context.close();
    }
    expect((await client.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(403);
    const entry = reviewer.page.getByTestId('report-entry');
    const open = async () => {
      await reviewer.page.goto('/reports/view/' + pid);
      await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 20000 });
      await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
      await entry
        .locator('nav button')
        .filter({ hasText: /待复核|Pending/ })
        .click();
      await expect(entry).toContainText(/待你审批|Assigned to you/);
    };
    await open();
    const reject = entry.getByRole('button', { name: /^驳回$|^Reject$/ });
    await expect(reject).toBeDisabled();
    await entry.getByLabel(/审批意见|Review comment/).fill('请更正预算');
    await reject.click();
    await expect(entry.getByRole('status')).toContainText(/已驳回|Rejected/);
    expect((await post(request, entryApi, send('OPEN', 2, key))).reviewComment).toBe('请更正预算');
    expect((await request.post(entryApi, { data: send('POST', 2, key) })).ok()).toBeFalsy();
    const second = await post(request, entryApi, send('SUBMIT', 2, key));
    expect(second.workflowInstance).not.toBe(submission.workflowInstance);
    const stale = await client.post(entryApi, {
      data: { ...send('APPROVE', 3, key), taskId: original },
    });
    expect([403, 409]).toContain(stale.status());
    expect((await post(request, entryApi, send('WITHDRAW', 3, key))).current.state).toBe('DRAFT');
    const third = await post(request, entryApi, send('SUBMIT', 4, key));
    expect(third.workflowInstance).not.toBe(second.workflowInstance);
    await todo(third.workflowInstance);
    await open();
    await entry.getByLabel(/审批意见|Review comment/).fill('预算调整已核对，同意按申请金额执行。');
    await entry.screenshot({ path: test.info().outputPath('entry-workflow.png') });
    await entry.getByRole('button', { name: /复核通过|Approve/ }).click();
    await expect(entry.getByRole('status')).toContainText(/待入账|Approved/);
    const result = await post(request, entryApi, send('POST', 6, key));
    expect(result.current.state).toBe('POSTED');
    expect(result.history.map((h: { action: string }) => h.action)).toEqual([
      'POST',
      'APPROVE',
      'SUBMIT',
      'WITHDRAW',
      'SUBMIT',
      'REJECT',
      'SUBMIT',
    ]);
    expect(
      (await post(request, preview(pid), {})).instances.map((x: { value: string }) => x.value),
    ).toEqual(['华东']);
    const period = '2026-11';
    const outside = await post(request, entryApi, { ...send('SUBMIT', 0), period });
    expect(outside.workflowPhase).toBe('RUNNING');
    const externalId = outside.current.id;
    const recover = {
      pid,
      revision: 2,
      generation: 1,
      period,
      action: 'RECOVER',
      expected: 1,
      id: externalId,
      requestId: randomUUID(),
    };
    expect((await request.post(entryApi, { data: recover })).status()).toBe(409);
    await post(client, '/api/bpm/tasks/' + (await todo(outside.workflowInstance)) + '/approve', {
      comment: 'External decision',
      variables: {},
    });
    expect(
      (await request.post(entryApi, { data: { ...send('POST', 1, externalId), period } })).status(),
    ).toBe(409);
    expect((await client.post(entryApi, { data: recover })).status()).toBe(403);
    expect(
      (await request.post(entryApi, { data: { ...recover, rows: outside.rows } })).status(),
    ).toBe(422);
    expect((await request.post(entryApi, { data: { ...recover, expected: 0 } })).status()).toBe(
      409,
    );
    await page.goto('/reports/view/' + pid);
    const reader = page.getByTestId('report-entry');
    await reader.getByLabel(/填报期间|Entry period/).fill(period, { timeout: 25000 });
    await reader.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await expect(reader.getByText(/流程已在填报外结束|workflow ended externally/)).toBeVisible();
    await reader.screenshot({ path: test.info().outputPath('recovery.png') });
    const sent = page.waitForRequest(
      (r) =>
        r.url().endsWith(entryApi) &&
        r.method() === 'POST' &&
        r.postDataJSON().action === 'RECOVER',
    );
    await reader.getByRole('button', { name: /恢复草稿|Recover draft/ }).click();
    await expect(reader.getByRole('status')).toContainText(/草稿|Draft/);
    const replay = await post(request, entryApi, (await sent).postDataJSON());
    expect(replay.current).toMatchObject({ state: 'DRAFT', revision: 2 });
    expect(replay.rows).toEqual(outside.rows);
    expect(replay.workflowInstance).toBeFalsy();
    expect(replay.history.map((h: { action: string }) => h.action)).toEqual(['RECOVER', 'SUBMIT']);
    const again = await post(request, entryApi, {
      ...send('SUBMIT', 2, externalId),
      period,
      rows: replay.rows,
    });
    expect(again.workflowInstance).not.toBe(outside.workflowInstance);
    await post(client, entryApi, {
      ...send('APPROVE', 3, externalId),
      period,
      taskId: await todo(again.workflowInstance),
    });
    expect(
      (await post(request, entryApi, { ...send('POST', 4, externalId), period })).current.state,
    ).toBe('POSTED');
    await post(request, root + '/' + process.pid + '/undeploy', {});
    expect((await request.delete(root + '/' + process.pid)).ok()).toBeTruthy();
  } finally {
    await reviewer.context.close();
  }
};

export const checkAP01ModelProcessApprovalAndReportDraft: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const app = page.getByTestId('report-app');
  const open = async () => {
    await page.goto('/report-designer');
    await app
      .getByRole('button', { name: /报表应用向导|Report application wizard/ })
      .click({ timeout: 30000 });
  };
  await open();
  await app.getByLabel(/应用名称|App name/).fill('费用核对');
  await app.getByLabel(/分组名称|Group label/).fill('成本中心');
  await app.getByLabel(/指标名称|Metric label/).fill('金额');
  await app.getByRole('button', { name: /预览依赖|Preview dependencies/ }).click();
  const code = (await app.getByTestId('application-code').textContent())!.trim();
  const step = app.getByTestId('app-step');
  const advance = async (path: string) => {
    const done = page.waitForResponse(
      (r) => new URL(r.url()).pathname.endsWith(path) && r.request().method() === 'POST',
      { timeout: 20000 },
    );
    await step.click();
    const response = await done;
    expect(response.ok(), (await response.text()).slice(0, 160)).toBeTruthy();
    const body = await response.json();
    expect(String(body.code), body.message).toBe('0');
    return body.data;
  };
  const model = await advance('/api/meta/models');
  expect(model.status).toBe('draft');
  const flow = await advance('/api/approval-access/templates/create');
  expect(flow.status).toBe('draft');
  page.once('dialog', (d) => d.dismiss());
  await step.click();
  await expect(step).toContainText(/发布业务模型|Publish business model/);
  page.once('dialog', (d) => d.accept());
  expect((await advance('/publish')).status).toBe('published');
  page.once('dialog', (d) => d.accept());
  expect((await advance('/deploy')).status).toBe('deployed');
  const draft = await advance('/api/report-definitions');
  expect(draft.code).toBe(code + '_report');
  const row = await post(request, '/api/dynamic/' + code + '/create', {
    [code + '_name']: 'Operations',
    [code + '_amount']: 725,
  });
  const trial = await post(request, preview(draft.pid), {});
  expect(trial.totals.total).toBe(725);
  const instance = await advance('/api/approval-access/templates/start');
  expect(instance.status).toBe('running');
  await advance('/approve');
  await expect(app.getByRole('status')).toContainText(/复核完成|Review completed/);
  const other = await actor(page, browser, [], 'all', false);
  try {
    const denied = await other.page.request.post('/api/approval-access/templates/create', {
      data: {
        processKey: code + '_review',
        processName: 'Forbidden',
        template: 'starter-review',
      },
    });
    expect(denied.status()).toBe(403);
    expect(
      (await other.page.request.post('/api/bpm/process-definitions', { data: {} })).ok(),
    ).toBeFalsy();
    expect((await other.page.request.get('/api/report-definitions/' + draft.pid)).status()).toBe(
      403,
    );
  } finally {
    await other.context.close();
  }
  await open();
  await expect(app.getByRole('status')).toContainText(/复核完成|Review completed/);
  await app.screenshot({ path: test.info().outputPath('reviewed.png') });
  const history = await (await request.get('/api/report-publications/' + draft.pid)).json();
  expect(history.data).toEqual([]);
  const disposable = await post(request, '/api/dynamic/' + code + '/create', {
    [code + '_name']: 'Temporary',
    [code + '_amount']: 1,
  });
  expect((await request.delete('/api/dynamic/' + code + '/' + disposable.pid)).ok()).toBeTruthy();
  page.once('dialog', (d) => d.accept());
  await app.getByRole('button', { name: /卸载应用|Uninstall app/ }).click();
  await expect(app.getByLabel(/应用名称|App name/)).toBeVisible({ timeout: 15000 });
  expect((await request.get('/api/report-definitions/' + draft.pid)).ok()).toBeFalsy();
  const modelAfter = await request.get('/api/meta/models/' + model.pid);
  expect((await modelAfter.json()).data.status).toBe('archived');
  const check = await request.post('/api/plugins/import/verify-reference-integrity');
  expect(check.ok()).toBeTruthy();
  expect(await check.json()).toMatchObject({ valid: true, danglingReferences: [] });
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127[.]0[.]0[.]1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    expect(code).toMatch(/^rpa_[0-9a-f]{12}$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const commands = await db.query(
        "select code,status,is_current from ab_command_definition where model_code=$1 and extension->>'platformSeed'='dynamicWrite' order by code",
        [code],
      );
      expect(commands.rows).toEqual(
        ['create', 'delete'].map((operation) => ({
          code: 'dynamic.' + operation + '.' + code,
          status: 'archived',
          is_current: false,
        })),
      );
      const retained = await db.query(
        'select "' + code + '_amount" as amount from "' + code + '" where pid=$1',
        [row.pid],
      );
      expect(Number(retained.rows[0].amount)).toBe(725);
    } finally {
      await db.end();
    }
  }
  const removed = await (await request.get('/api/bpm/process-definitions/' + flow.pid)).json();
  expect(removed).toMatchObject({
    code: '1',
    message: 'Process definition not found: ' + flow.pid,
  });
};

export const checkTM02DomainReconcileEachPrintedPageAnd =
  (op: (typeof industryCases)[number][6], domain: (typeof industryCases)[number][0]): Scenario =>
  async ({ page, request }) => {
    const values = [101, 203, 307, 409, 511, 623];
    const target = { sum: 2154, avg: 359, max: 623, min: 101 }[op];
    const rows = values.map((v, i): [string, number] => ['Unit' + (i + 1), v]);
    const { market, open } = await industryData(page, request, rows);
    await market.getByTestId('industry-' + domain).click();
    await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
    const preset = market.getByTestId('installed-' + domain);
    await preset.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }).click();
    await command(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await command(page, /保存报表|Save report/).click();
    await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
    const original = page.url().split('/').pop()!;
    const dsl = (await (await request.get('/api/report-definitions/' + original)).json()).data.dsl;
    dsl.page.maxDataRows = 2;
    const { pid } = await save(request, id(), dsl);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await page.goto('/reports/view/' + pid + '?jobs=1');
    const pending = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
    );
    await page.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 25000 });
    const run = (await (await pending).json()).data;
    expect(run.pages).toBeGreaterThan(1);
    const shown = page.getByTestId('sealed-preview');
    const { writeFileSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    const url = '/api/report-runs/' + run.runId;
    const getPdf = (bytes: Buffer, name: string) => {
      const path = test.info().outputPath(domain + name + '.pdf');
      writeFileSync(path, bytes);
      const pages = execFileSync('pdftotext', ['-raw', path, '-'], {
        encoding: 'utf8',
        timeout: 10000,
      }).split('\f');
      expect(pages.pop()?.trim()).toBe('');
      expect(pages.length).toBe(run.pages);
      return pages;
    };
    async function output(format: string) {
      const res = await request.post(url + '/exports?format=' + format, {
        headers: { 'Idempotency-Key': id() },
      });
      const job = (await res.json()).data.jobId;
      await expect
        .poll(
          async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
          { timeout: 30000 },
        )
        .toBe('SUCCEEDED');
      return (await request.get('/api/report-artifacts/' + job + '/content')).body();
    }
    const printLink = shown.getByRole('link', { name: /打印副本|print copy/ });
    await expect(printLink).toHaveAttribute('href', url + '/print');
    const print = getPdf(await (await request.get(url + '/print')).body(), '-print');
    const pdf = getPdf(await output('pdf'), '-export');
    const XLSX = await import('xlsx');
    const bytes = await output('xlsx');
    writeFileSync(test.info().outputPath(domain + '.xlsx'), bytes);
    const book = XLSX.read(bytes, { type: 'buffer' });
    expect(book.SheetNames.length).toBe(run.pages);
    const labels: string[] = [];
    const all: string[][] = [];
    for (let i = 0; i < run.pages; i++) {
      if (i) {
        const response = page.waitForResponse((r) => r.url().endsWith(url + '/pages/' + (i + 1)));
        await shown.getByRole('button', { name: /向后翻页|Forward/ }).click();
        expect((await response).ok()).toBeTruthy();
      }
      const payload = (await (await request.get(url + '/pages/' + (i + 1))).json()).data.pages[0];
      const cells = payload.lines.flatMap((l: { boxes: { raw: string }[] }) =>
        l.boxes.map((c) => c.raw),
      );
      const grid = dsl.layout.kind === 'cellGrid';
      expect(run.pages).toBe(grid ? 4 : 3);
      const expected = grid && i >= 2 ? rows.slice(i + 2, i + 3) : rows.slice(i * 2, i * 2 + 2);
      expect(cells.filter((k: string) => /^Unit[1-6]$/.test(k))).toEqual(expected.map(([k]) => k));
      const sheet = shown.getByTestId('paper-sheet');
      for (const [label] of expected) await expect(sheet).toContainText(label);
      await expect(shown).toContainText(i + 1 + ' / ' + run.pages);
      await sheet.screenshot({ path: test.info().outputPath('page-' + (i + 1) + '.png') });
      const tab = book.Sheets[book.SheetNames[i]];
      const excel = Object.entries(tab)
        .filter(([key]) => !key.startsWith('!'))
        .map(([, c]) => c.v)
        .join(' ');
      // Compare table data only. The first page chart has labels for all groups.
      const web = await sheet.evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('svg,[data-testid="block-art"]').forEach((n) => n.remove());
        return copy.textContent ?? '';
      });
      const surfaces = [web, print[i], pdf[i], excel].map((s) => s.replaceAll(',', ''));
      all.push(surfaces);
      writeFileSync(
        test.info().outputPath('page-' + (i + 1) + '.json'),
        JSON.stringify({ cells, surfaces }, null, 2),
      );
      expect(print[i].replace(/\s/g, '')).toContain('AuraBootM');
      for (const [label, value] of rows) {
        const present = cells.includes(label);
        if (present) labels.push(label);
        for (const text of surfaces) {
          expect(text.includes(label), label + ' page ' + (i + 1) + ' ' + text.slice(0, 140)).toBe(
            present,
          );
          if (present) expect(text).toContain(String(value));
        }
      }
    }
    expect(labels.sort()).toEqual(rows.map(([k]) => k));
    for (const surface of all[all.length - 1]) expect(surface).toContain(String(target));
    await open();
    await preset.getByRole('button', { name: /卸载模板|Uninstall template/ }).click();
    await expect(preset).toHaveCount(0);
  };

export const checkPO05ResumeTheExactDraftSubmitAnd: Scenario = async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(130000);
  const { cmd, code } = await publishEntry(request, true);
  const reviewer = await actor(
    page,
    browser,
    [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
      'report.fill.review',
    ],
    'all',
    false,
  );
  const path = portalApi + '/entries?query=' + code + '&kind=';
  const list = async (client: APIRequestContext, kind: string) => {
    const res = await client.get(path + kind);
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).data.items;
  };
  const inbox = async (view: Page, kind: string) => {
    await view.goto('/report-designer');
    const hub = view.getByTestId('report-task-center');
    await hub.locator('summary').click({ timeout: 30000 });
    await hub.getByRole('searchbox').fill(code);
    await hub.getByRole('combobox').selectOption(kind);
    await expect(hub.getByRole('link', { name: code })).toHaveCount(1, { timeout: 15000 });
    return hub;
  };
  try {
    const client = reviewer.page.request;
    const saved = await post(request, entryApi, {
      ...cmd,
      action: 'SAVE',
      expected: 0,
      requestId: randomUUID(),
      rows: {
        main: [{ key: 'east', values: { e2et_order_remark: '华东', e2et_order_amount: 312.5 } }],
      },
    });
    expect(await list(client, 'review')).toEqual([]);
    expect((await client.get(path + 'mine')).status()).toBe(403);
    expect((await request.get(path + 'mine&offset=-1')).status()).toBe(422);
    const personal = await list(request, 'mine');
    expect(personal).toHaveLength(1);
    expect(personal[0]).toMatchObject({
      period: cmd.period,
      entryId: saved.current.id,
      state: 'DRAFT',
      entryRevision: 1,
    });
    expect(JSON.stringify(personal)).not.toContain('华东');
    const mine = await inbox(page, 'mine');
    await expect(mine).toContainText(cmd.period);
    const old = await mine.getByRole('link').getAttribute('href');
    await mine.getByRole('link').click();
    const editor = page.getByTestId('report-entry');
    await expect(editor.getByLabel('订单总额 1')).toHaveValue('312.5', { timeout: 20000 });
    await editor.getByRole('button', { name: /提交填报|Submit entry/ }).click();
    await expect(editor.getByRole('status')).toContainText(/待复核|Pending/);
    expect(await list(request, 'review')).toEqual([]);
    const pending = await inbox(reviewer.page, 'review');
    await expect(pending).toContainText(/待复核|Pending/);
    await pending.screenshot({ path: test.info().outputPath('review-inbox.png') });
    await pending.getByRole('link').click();
    const review = reviewer.page.getByTestId('report-entry');
    await expect(review.getByRole('status')).toContainText(/待复核|Pending/, { timeout: 20000 });
    await review.getByRole('button', { name: /复核通过|Approve/ }).click();
    await expect(review.getByRole('status')).toContainText(/待入账|Approved/);
    expect(await list(client, 'review')).toEqual([]);
    expect((await list(request, 'mine'))[0].state).toBe('APPROVED');
    await post(request, '/api/report-publications/' + cmd.pid, { action: 'WITHDRAW', expected: 1 });
    expect(await list(request, 'mine')).toEqual([]);
    await post(request, '/api/report-publications/' + cmd.pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 2,
      role: '*',
    });
    expect(await list(request, 'mine')).toEqual([]);
    await page.goto(old!);
    await expect(editor.getByRole('alert')).toContainText(/任务链接已失效|no longer valid/, {
      timeout: 20000,
    });
    await expect(editor.getByLabel('订单总额 1')).toHaveCount(0);
  } finally {
    await reviewer.context.close();
  }
};

export const checkPO04TaskCenterLimitsHistoryToAuthorized: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const tag = id();
  const { doc } = await seed(request, request, true);
  const publish = async (suffix: string) => {
    const { pid } = await save(request, id(), { ...doc, title: tag + suffix });
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const input = {
      pid,
      revision: 1,
      publication: 1,
      parameters: {},
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
    };
    const run = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: input,
    });
    expect(run.ok()).toBeTruthy();
    return { input, runId: (await run.json()).data.runId };
  };
  const first = await publish('North'),
    second = await publish('West');
  const api = portalApi + '/tasks?kind=';
  const jobs = async (client: APIRequestContext, kind: string) =>
    (await (await client.get(api + kind + '&query=' + tag)).json()).data.items;
  const other = await actor(page, browser, [], 'all', false);
  try {
    expect(await jobs(other.page.request, 'runs')).toEqual([]);
    expect((await other.page.request.get(api + 'exports')).status()).toBe(403);
    expect((await request.get(api + 'runs&offset=-1')).status()).toBe(422);
  } finally {
    await other.context.close();
  }
  expect(
    (
      await request.post('/api/report-runs/' + first.runId + '/exports?format=pdf', {
        headers: { 'Idempotency-Key': id() },
      })
    ).ok(),
  ).toBeTruthy();
  const schedule = '/api/report-schedules/runtime';
  const subscription = await request.post(schedule, {
    headers: { 'Idempotency-Key': id() },
    data: { input: second.input, format: 'xlsx', zone: 'Asia/Shanghai', cron: '0 0 0 * * *' },
  });
  expect(subscription.ok()).toBeTruthy();
  const key = (await subscription.json()).data;
  try {
    await page.goto('/report-designer');
    const hub = page.getByTestId('report-task-center');
    await hub.locator('summary').click({ timeout: 30000 });
    await hub.getByRole('searchbox').fill(tag);
    await expect(hub.getByRole('link')).toHaveCount(2);
    const kind = hub.getByRole('combobox');
    await kind.selectOption('exports');
    await expect(hub.getByRole('link')).toHaveCount(1);
    await expect(hub).toContainText('PDF');
    await expect(hub.getByRole('link')).toHaveText(tag + 'North');
    await hub
      .locator('.task-switch')
      .getByRole('button', { name: /^订阅$|^Schedules$/ })
      .click();
    await expect(kind).toHaveValue('subscriptions');
    await kind.selectOption('subscriptions');
    await expect(hub.getByRole('link')).toHaveText(tag + 'West');
    await expect(hub).toContainText('XLSX');
    await hub.screenshot({ path: test.info().outputPath('tasks.png') });
    await hub.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(second.input.pid + '[?]jobs=1$'));
    await expect(page.getByTestId('report-runtime')).toBeVisible();
    await post(request, '/api/report-publications/' + first.input.pid, {
      action: 'WITHDRAW',
      expected: 1,
    });
    expect(await jobs(request, 'exports')).toEqual([]);
    expect(await jobs(request, 'runs')).toMatchObject([{ title: tag + 'West' }]);
  } finally {
    expect((await request.delete(schedule + '/' + key)).ok()).toBeTruthy();
  }
  expect(await jobs(request, 'subscriptions')).toEqual([]);
};

export const checkPP04PP10PickOrganizationChildDepartmentAnd: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const user = await actor(
    page,
    browser,
    [
      'model.org_department.read',
      'model.org_employee.read',
      'org.hr.read',
      'model.e2et_order.read',
      'e2et.order.read',
    ],
    'all',
    false,
  );
  try {
    const fullTrees: string[] = [];
    user.page.on('request', (req) => {
      if (req.url().includes('/api/org/departments/tree')) fullTrees.push(req.url());
    });
    const code = id(),
      member = await provisionOwnedTenantUser(page, code);
    const create = (model: string, data: Record<string, unknown>) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const root = await create('org_department', {
      org_dept_code: code,
      org_dept_name: code + ' HQ',
    });
    const team = await create('org_department', {
      org_dept_code: code + 'b',
      org_dept_name: code + ' West',
      org_dept_parent_id: root.pid,
    });
    for (let i = 0; i < 20; i++) {
      await create('org_department', {
        org_dept_code: code + 'x' + i,
        org_dept_name: code + ' Office ' + i,
        org_dept_parent_id: root.pid,
      });
    }
    const doc = load('charts.cellgrid');
    const ds = doc.datasets[0];
    delete doc.charts;
    doc.parameters = [];
    doc.panel = { columns: 3, rules: [], controls: [] };
    ds.filters = [];
    const widgets = ['organization', 'department', 'member'];
    const fields = ['e2et_order_title', 'e2et_order_desc', 'e2et_order_remark'];
    const ids = [root.pid, team.pid, member.userPid];
    for (const [i, widget] of widgets.entries()) {
      const parameter = 'pick' + i;
      doc.parameters.push({
        id: parameter,
        label: widget,
        kind: 'text',
        input: 'user',
        required: false,
      });
      doc.panel.controls.push({ parameter, widget, span: 1 });
      ds.filters.push({
        field: fields[i],
        value: { kind: 'param', param: parameter },
        missing: 'omit',
        operator: 'eq',
      });
    }
    for (const [i, amount] of [371, 81, 82, 83].entries()) {
      await create('e2et_order', {
        ...Object.fromEntries(fields.map((key, j) => [key, j === i - 1 ? code : ids[j]])),
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await user.page.goto('/reports/view/' + pid);
    const pickers = user.page.getByTestId('global-panel').getByTestId('option-picker');
    await expect(pickers).toHaveCount(3, { timeout: 25000 });
    for (let i = 0; i < 3; i++) {
      const picker = pickers.nth(i);
      await picker.getByRole('searchbox').fill(code);
      if (i === 1) {
        await expect(picker.getByRole('radio')).toHaveCount(20);
        await expect(picker.getByLabel(code + ' HQ')).toHaveCount(0);
        const inserted = await create('org_department', {
          org_dept_code: code + 'new',
          org_dept_name: code + ' AAA',
          org_dept_parent_id: root.pid,
        });
        const response = user.page.waitForResponse(
          (r) =>
            r.url().endsWith('/api/org/departments/options') &&
            r.request().postDataJSON().page === 1,
        );
        await picker.getByRole('button', { name: /下一页|Next/ }).click();
        const reply = await response;
        expect(reply.request().postDataJSON().after.value).toBeTruthy();
        expect((await reply.json()).data.rows).toHaveLength(1);
        expect(fullTrees).toEqual([]);
        const direct = await post(user.page.request, '/api/org/departments/options', {
          includeRoots: false,
          search: code,
          page: 1,
          selected: [root.pid, inserted.pid],
        });
        expect(direct.rows).toHaveLength(2);
        expect(direct.resolved).toHaveLength(1);
        expect(direct.resolved[0].value).toBe(inserted.pid);
        expect(direct.rows.map((row: { value: string }) => row.value)).not.toContain(inserted.pid);
        const last = picker.getByRole('radio');
        await expect(last).toHaveCount(1);
        const name = (await last.locator('..').innerText()).trim();
        await last.check();
        await picker.getByRole('button', { name: /上一页|Previous/ }).click();
        await expect(picker.getByTestId('directory-selection')).toContainText(name);
        await expect(picker.getByRole('radio')).toHaveCount(20);
        const other = name === code + ' West' ? code + ' Office 0' : code + ' West';
        await picker.getByRole('searchbox').fill(other);
        await expect(picker.getByRole('radio')).toHaveCount(1);
        await expect(picker.getByRole('radio', { name: other })).not.toBeChecked();
        await expect(picker.getByRole('radio', { name, exact: true })).toHaveCount(0);
        await expect(picker.getByTestId('directory-selection')).toContainText(name);
        await picker.screenshot({ path: test.info().outputPath('PP10.png') });
        await picker.getByRole('searchbox').fill(code + ' West');
      }
      const choice =
        i === 2
          ? picker.getByRole('radio').first()
          : picker.getByLabel(code + (i ? ' West' : ' HQ'));
      await choice.check({ timeout: 10000 });
      await expect(choice).toBeChecked();
    }
    const run = user.page.getByTestId('report-runtime');
    await run.locator('summary').first().click();
    const issued = user.page.waitForRequest(
      (r) => r.url().endsWith('/api/report-runs') && r.method() === 'POST',
    );
    await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    expect((await issued).postDataJSON().parameters).toMatchObject({
      pick0: ids[0],
      pick1: ids[1],
      pick2: ids[2],
    });
    await expect(run.getByTestId('sealed-preview')).toContainText('371', { timeout: 15000 });
  } finally {
    await user.context.close();
  }
};

export const checkPP05CascadeGroupCompanyDepartmentEmployeeAnd: Scenario = async ({
  page,
  request,
}) => {
  const names = ['集团', '公司', '部门', '人员', '客户'];
  const models: string[] = [];
  for (const [level, label] of names.entries()) {
    models.push(
      await physicalSource(
        request,
        label,
        { key: 'string', name: 'string', parent: 'string', amount: 'decimal' },
        ['甲', '乙'].map((team, i) => ({
          key: 'k' + level + i,
          name: team + label,
          parent: level ? 'k' + (level - 1) + i : 'root',
          amount: i ? 425 : 350,
        })),
      ),
    );
  }
  expect(new Set(models).size).toBe(5);
  const customer = models[4];
  const doc = block(
    { kind: 'model', modelCode: customer },
    customer + '_name',
    customer + '_amount',
  );
  doc.panel = { columns: 3, controls: [], rules: [] };
  doc.datasets = [];
  for (const [level, modelCode] of models.entries()) {
    const parameter = 'scope' + level,
      dataset = level === 4 ? 'orders' : 'options' + level;
    const param = {
      id: parameter,
      label: names[level],
      kind: 'text',
      input: 'user',
      required: false,
    };
    doc.parameters.push(param);
    doc.datasets.push({
      id: dataset,
      source: { kind: 'model', modelCode },
      grain: [modelCode + '_key'],
      orderBy: [{ field: modelCode + '_key', direction: 'asc' }],
      fields: ['key', 'name', 'parent', 'amount'].map((key) => ({
        id: modelCode + '_' + key,
        label: key,
        type: key === 'amount' ? 'decimal' : 'string',
        nullable: false,
      })),
      filters:
        level === 4
          ? [
              {
                field: modelCode + '_key',
                operator: 'eq',
                value: { kind: 'param', param: parameter },
                missing: 'omit',
              },
            ]
          : [],
    });
    doc.panel.controls.push({
      parameter,
      widget: 'lookup',
      span: 1,
      lookup: {
        dataset,
        valueField: modelCode + '_key',
        labelField: modelCode + '_name',
        ...(level ? { dependsOn: 'scope' + (level - 1), filterField: modelCode + '_parent' } : {}),
      },
    });
  }
  const { pid } = await save(request, id(), doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const pickers = page.getByTestId('global-panel').getByTestId('option-picker');
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').first().click({ timeout: 25000 });
  for (const team of ['甲', '乙']) {
    for (const [i, label] of names.entries()) {
      const picker = pickers.nth(i);
      if (i) await expect(picker.getByRole('radio')).toHaveCount(1);
      await picker.getByLabel(team + label).check();
      if (!i) await expect(pickers).toHaveCount(2);
    }
    await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    const preview = run.getByTestId('sealed-preview');
    await expect(preview).toContainText(team + '客户', { timeout: 15000 });
    await expect(preview).toContainText(team === '甲' ? '350' : '425');
    await expect(preview).not.toContainText((team === '甲' ? '乙' : '甲') + '客户');
  }
};

export const checkDS06ReconcileFivePhysicalModelsAtUnequal: Scenario = async ({
  page,
  request,
}) => {
  const code = id();
  const models = new Set<string>();
  const source = async (name: string, count: number, unit: number) => {
    const modelCode = await physicalSource(
      request,
      name,
      { seq: 'decimal', customer: 'decimal', amount: 'decimal' },
      Array.from({ length: count }, (_, i) => ({
        seq: i + 1,
        customer: (i % 2) + 1,
        amount: unit * (i + 1),
      })),
    );
    models.add(modelCode);
    const d = block({ kind: 'model', modelCode }, modelCode + '_seq', modelCode + '_amount');
    d.datasets[0].fields = ['seq', 'customer', 'amount'].map((field) => ({
      id: modelCode + '_' + field,
      label: field === 'amount' ? name : field,
      type: 'decimal',
      nullable: false,
    }));
    return d;
  };
  await reconcileFiveFacts(page, request, code, source);
  expect(models.size).toBe(5);
};
