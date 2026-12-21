/** Real project delivery through existing colleague, draft and approval surfaces. */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { authenticateBffSession } from '../../helpers/bff-auth-session';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';
import { navigateToMenuByClick } from '../helpers';

test.use({
  storageState: { cookies: [], origins: [] },
  locale: 'zh-CN',
  viewport: { width: 1440, height: 1000 },
});
const shots = process.env.AURA_EVIDENCE_DIR ?? 'test-results/agent-delivery';
async function body(response: Pick<Awaited<ReturnType<APIRequestContext['get']>>, 'ok' | 'json'>) {
  expect(response.ok()).toBe(true);
  const value = await response.json();
  expect(String(value.code), value.message).toBe('0');
  return value;
}
async function command(api: APIRequestContext, code: string, payload: Record<string, unknown>) {
  const value = await body(
    await api.post(`/api/meta/commands/execute/${code}`, {
      data: { operationType: 'CREATE', payload },
    }),
  );
  expect(value.data.data.recordPid).toBeTruthy();
  return value.data.data.recordPid as string;
}
interface ShowcaseFixture {
  suffix: string;
  projectName: string;
  project: string;
  customer: string;
  owner: string;
  tenantId: string;
  preparedAgentPid?: string;
  preparedAgentCode?: string;
}
async function setup(page: Page, base: string): Promise<ShowcaseFixture> {
  expect(process.env.PW_REQUIRE_LIVE_LLM).toBe('1');
  expect(process.env.PW_DELIVERY_SHOWCASE).toBe('1');
  mkdirSync(shots, { recursive: true });
  const identity = await authenticateBffSession(
    page.context().request,
    base,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  const suffix = randomUUID().slice(0, 8);
  if (process.env.PW_SHOWCASE_FIXTURE_FILE) {
    const prepared = JSON.parse(readFileSync(process.env.PW_SHOWCASE_FIXTURE_FILE, 'utf8'));
    expect(prepared.baseURL).toBe(base);
    expect(prepared.tenantId).toBe(identity.tenantId);
    expect(prepared.projectName).toBe('供应链协同平台一期（演示）');
    expect(prepared.preparedAgentPid).toBeTruthy();
    const saved = await businessSnapshot(page.request, prepared.project);
    expect(saved.project.tpm_pj_name).toBe(prepared.projectName);
    expect(saved.project.tpm_pj_progress).toBe(67);
    expect(saved.project.tpm_pj_customer_id).toBe(prepared.customer);
    expect(saved.tasks).toHaveLength(1);
    expect(saved.tasks[0].tpm_ts_title).toBe('接口联调准备');
    return { ...prepared, owner: identity.userPid };
  }
  const customer = await command(page.request, 'tpm:create_customer', {
    tpm_cu_name: '澄川制造（演示）',
    tpm_cu_contact: '虚构联系人',
  });
  const projectName = '供应链协同平台一期（演示）';
  const project = await command(page.request, 'tpm:create_project', {
    tpm_pj_name: projectName,
    tpm_pj_customer_id: customer,
    tpm_pj_owner_user: identity.userPid,
    tpm_pj_progress: 67,
    tpm_pj_risk_summary: '客户测试环境尚未开放',
    tpm_pj_next_action: '联系客户开放测试环境',
  });
  await command(page.request, 'tpm:create_task', {
    tpm_ts_title: '接口联调准备',
    tpm_ts_project_id: project,
    tpm_ts_assignee: '林晓',
    tpm_ts_description: '核对接口验收清单',
  });
  return {
    suffix,
    projectName,
    project,
    customer,
    owner: identity.userPid,
    tenantId: identity.tenantId,
  };
}
async function taskRows(api: APIRequestContext, title: string) {
  const value = await body(
    await api.get('/api/dynamic/tpm_task/list', {
      params: {
        pageSize: '100',
        filters: JSON.stringify([{ fieldName: 'tpm_ts_title', operator: 'EQ', value: title }]),
      },
    }),
  );
  return value.data.records as Array<Record<string, unknown>>;
}
async function businessSnapshot(api: APIRequestContext, projectPid: string) {
  const project = await body(await api.get(`/api/dynamic/tpm_project/${projectPid}`));
  const tasks = await body(
    await api.get('/api/dynamic/tpm_task/list', {
      params: {
        pageSize: '100',
        filters: JSON.stringify([
          { fieldName: 'tpm_ts_project_id', operator: 'EQ', value: projectPid },
        ]),
      },
    }),
  );
  const fields = (row: Record<string, unknown>, prefix: string) =>
    Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => key === 'pid' || key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  return {
    project: fields(project.data, 'tpm_pj_'),
    tasks: tasks.data.records
      .map((row: Record<string, unknown>) => fields(row, 'tpm_ts_'))
      .sort((a: Record<string, unknown>, b: Record<string, unknown>) =>
        String(a.pid).localeCompare(String(b.pid)),
      ),
  };
}
async function send(page: Page, text: string) {
  const chat = page.getByTestId('agent-chat-page');
  await chat.getByTestId('aurabot-input').fill(text);
  const completed = page.waitForResponse(
    (r) => r.url().includes('/api/ai/aurabot/chat/stream') && r.request().method() === 'POST',
    { timeout: 120_000 },
  );
  await chat.getByTestId('aurabot-send').click();
  const response = await completed;
  expect(response.status()).toBe(200);
  return response;
}

async function capture(page: Page, id: string) {
  await page.screenshot({ animations: 'disabled', path: join(shots, `${id}.png`), fullPage: true });
}

test('SHOWCASE: one fictional project from current facts through reviewed writes to exact receipts', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(360_000);
  const fixture = await setup(page, baseURL!);
  writeFileSync(
    join(shots, 'fixture.json'),
    JSON.stringify({ ...fixture, baseURL, fictional: true }, null, 2),
  );

  let agentPid: string;
  let stored: { agent_code: string; allowed_models: string; tools: string };
  if (fixture.preparedAgentPid) {
    agentPid = fixture.preparedAgentPid;
    stored = (await body(await page.request.get(`/api/dynamic/agent-definition/${agentPid}`))).data;
    expect(stored.agent_code).toBe(fixture.preparedAgentCode);
    await page.goto('/home');
    await navigateToMenuByClick(page, ['AI 中心', 'AI 同事']);
    await page.getByTestId(`agent-chat-${stored.agent_code}`).click();
  } else {
    const department = (
      await body(
        await page.request.post('/api/org/departments', {
          data: {
            org_dept_name: '项目交付演示部',
            org_dept_code: `delivery_${fixture.suffix}`,
            org_dept_status: 'active',
            org_dept_order: 1,
          },
        }),
      )
    ).data.pid;
    const position = (
      await body(
        await page.request.post('/api/dynamic/org_position/create', {
          data: {
            org_pos_name: '项目交付负责人',
            org_pos_code: `delivery_${fixture.suffix}`,
            org_pos_dept_id: department,
            org_pos_level: 'P5',
            org_pos_status: 'active',
          },
        }),
      )
    ).data.pid;
    await page.goto('/home');
    await navigateToMenuByClick(page, ['AI 中心', 'AI 同事']);
    await page.getByTestId('create-agent-btn').click();
    await expect(page.getByTestId('wizard-template-project_delivery')).toBeVisible();
    await page.getByTestId('wizard-template-project_delivery').click();
    const name = '项目交付助理';
    await page.getByTestId('wizard-input-name').fill(name);
    await page.getByTestId('wizard-btn-next').click();
    await page.getByTestId('wizard-btn-next').click();
    await page.getByTestId('review-provider-select').selectOption('deepseek');
    await expect(page.getByTestId('review-tool-scope')).toContainText('不会授予角色');
    const created = page.waitForResponse(
      (r) => r.url().includes('/agent-definition/create') && r.request().method() === 'POST',
    );
    await page.getByTestId('wizard-btn-create').click();
    const receipt = await body(await created);
    agentPid = receipt.data.pid;
    await expect(page).toHaveURL(/ai_colleague_detail\?agentPid=/);
    stored = (await body(await page.request.get(`/api/dynamic/agent-definition/${agentPid}`))).data;
    expect(JSON.parse(stored.allowed_models)).toEqual(['tpm_project', 'tpm_task', 'tpm_milestone']);
    expect(JSON.parse(stored.tools)).toContain('cmd:tpm:create_task');
    await page.getByTestId('enroll-as-employee-btn').click();
    await page.getByTestId('enroll-dept-select').selectOption(department);
    await page.getByTestId('enroll-position-select').selectOption(position);
    const enrolled = page.waitForResponse(
      (r) => r.url().endsWith('/enroll-employee') && r.request().method() === 'POST',
    );
    await page.getByTestId('enroll-confirm-btn').click();
    await body(await enrolled);
    // Administrator fixture configuration is explicit; templates and enrollment grant no roles.
    const placement = (
      await body(await page.request.get(`/api/agent/definitions/${agentPid}/org-placement`))
    ).data;
    const employee = (
      await body(await page.request.get(`/api/dynamic/org_employee/${placement.employeePid}`))
    ).data;
    const memberPid = employee.org_emp_member_id;
    expect(memberPid).toBeTruthy();
    expect(
      (await body(await page.request.get(`/api/user-roles/member/${memberPid}`))).data,
    ).toEqual([]);
    const roles = (await body(await page.request.get('/api/roles/all'))).data;
    const deliveryRoles = roles.filter(
      (role: { code: string }) => role.code === 'tpm_delivery_manager',
    );
    expect(deliveryRoles).toHaveLength(1);
    const rolePids = deliveryRoles.map((role: { pid: string }) => role.pid);
    await body(
      await page.request.put('/api/user-roles/sync-by-pid', { data: { memberPid, rolePids } }),
    );
    expect(
      (await body(await page.request.get(`/api/user-roles/member/${memberPid}`))).data,
    ).toEqual(rolePids);
    await page.getByTestId('tab-releases').click();
    await page.getByTestId('publish-agent-release').click();
    const published = page.waitForResponse(
      (r) =>
        r.url().endsWith(`/api/agent/definitions/${agentPid}/publish`) &&
        r.request().method() === 'POST',
    );
    await page.getByTestId('confirm-publish-agent-release').click();
    await body(await published);
    await page.getByTestId('back-to-colleagues').click();
    await page.getByTestId(`agent-chat-${stored.agent_code}`).click();
  }
  await expect(page.getByTestId('agent-chat-page')).toBeVisible();
  await expect(page.getByText('已发布并部署不可变版本', { exact: true })).toBeHidden({
    timeout: 15_000,
  });
  await capture(page, 'DS00');
  await navigateToMenuByClick(page, ['项目交付', '项目']);
  await expect(page.getByRole('row').filter({ hasText: fixture.projectName })).toBeVisible();
  await capture(page, 'DS01');
  await navigateToMenuByClick(page, ['AI 中心', 'AI 同事']);
  await page.getByTestId(`agent-chat-${stored.agent_code}`).click();
  const beforeRead = await businessSnapshot(page.request, fixture.project);
  const summary = await send(
    page,
    `请查询项目“${fixture.projectName}”，只列三项：已记录的进度、风险原文和已有任务。不讨论项目阶段，不推断实际实施状态，不创建或更新记录。`,
  );
  const stream = await summary.text();
  expect(stream).not.toContain('No LLM provider configured');
  const chat = page.getByTestId('agent-chat-page');
  await expect(chat).toContainText('67', { timeout: 150_000 });
  await expect(chat).toContainText('客户测试环境尚未开放');
  await expect(chat).toContainText('接口联调准备');
  expect(await businessSnapshot(page.request, fixture.project)).toEqual(beforeRead);
  const session = summary.request().postDataJSON().sessionId;
  const traces = await (
    await page.request.get('/api/ai/traces', { params: { sessionId: session, pageSize: '20' } })
  ).json();
  const trace = traces.records.find((row: { input?: string }) =>
    row.input?.includes(fixture.projectName),
  );
  expect(trace, 'the live conversation must have a persistent product trace').toBeTruthy();
  const detail = await (await page.request.get(`/api/ai/traces/${trace.traceId}`)).json();
  expect(
    detail.spans.some(
      (span: { type: string; model: string; inputTokens: number }) =>
        span.type === 'generation' &&
        span.model === process.env.PW_EXPECT_LIVE_MODEL &&
        span.inputTokens > 0,
    ),
  ).toBe(true);

  await page.screenshot({
    animations: 'disabled',
    path: join(shots, 'DS02.png'),
    fullPage: true,
  });
  writeFileSync(join(shots, 'query-stream.txt'), stream);

  {
    await navigateToMenuByClick(page, ['项目交付', '任务']);
    await page.getByRole('button', { name: /^新建(?:任务)?$/ }).click();
    await expect(page.getByTestId('ai-fill-trigger')).toHaveCount(0);
    await expect(page.getByTestId('ai-fill-dialog')).toHaveCount(0);
    await page.getByTestId('select-trigger-tpm_ts_project_id').click();
    await page.getByRole('option', { name: fixture.projectName, exact: true }).click();
    const title = '培训材料复核';
    const hotkey = process.platform === 'darwin' ? 'Meta+j' : 'Control+j';
    await page.keyboard.press(hotkey);
    const bot = page.getByTestId('aurabot-panel');
    await expect(bot).toBeVisible();
    await expect(bot.getByTestId('agent-selector-trigger')).toContainText('项目交付助理', {
      timeout: 15_000,
    });
    await bot.getByTestId('agent-selector-trigger').click();
    await expect(bot.getByTestId('agent-selector-dropdown')).toBeVisible();
    await bot
      .getByTestId('agent-selector-dropdown')
      .getByRole('button', { name: /AuraBot/ })
      .click();
    await expect(bot.getByTestId('agent-selector-trigger')).toContainText('AuraBot');
    await expect(bot.getByTestId('chat-form-fill-hint')).toBeVisible();
    const consultation = page.waitForResponse(
      (r) => r.url().includes('/api/ai/aurabot/chat/stream') && r.request().method() === 'POST',
      { timeout: 120_000 },
    );
    await bot
      .getByTestId('aurabot-input')
      .fill(
        '请用一句话说明任务标题应如何命名，只说业务建议，不展示字段编码或表名；不要填写、创建或保存记录。',
      );
    await bot.getByTestId('aurabot-send').click();
    const consulted = await consultation;
    expect(consulted.request().postDataJSON().formFill).toBeUndefined();
    expect(await consulted.finished()).toBeNull();
    await expect(bot.getByTestId('aurabot-input')).toBeEnabled();
    await expect(page.locator('#tpm_ts_title')).toHaveValue('');
    expect(await taskRows(page.request, title)).toHaveLength(0);
    await capture(page, 'DS03-consult');

    const fillText = `根据纪要填写当前表单：
任务名称：培训材料复核。
负责人：林晓。
任务描述：检查培训手册和验收清单。
截止日期：未确定。
所属项目已选定，请保留。`;
    let calls = 0;
    const counter = (request: import('@playwright/test').Request) => {
      if (
        request.url().includes('/api/ai/aurabot/chat/stream') &&
        request.method() === 'POST' &&
        request.postDataJSON()?.formFill
      )
        calls++;
    };
    page.on('request', counter);
    async function fillDraft(captureInput: boolean) {
      await bot.getByTestId('aurabot-input').fill(fillText);
      if (captureInput) await capture(page, 'DS03');
      const pending = page.waitForResponse(
        (r) => r.url().includes('/api/ai/aurabot/chat/stream') && r.request().method() === 'POST',
        { timeout: 120_000 },
      );
      await bot.getByTestId('aurabot-send').click();
      const response = await pending;
      expect(response.request().postDataJSON()).toMatchObject({
        agentCode: 'aurabot',
        formFill: { modelCode: 'tpm_task' },
      });
      expect(await response.finished()).toBeNull();
      writeFileSync(join(shots, `draft-stream-${calls}.txt`), await response.text());
      await expect(
        bot.getByTestId('chat-form-fill-receipt').or(bot.getByTestId('chat-form-fill-notice')),
      ).toBeVisible({ timeout: 120_000 });
      await expect(bot.getByTestId('chat-form-fill-notice')).toHaveCount(0);
      await expect(bot.getByTestId('chat-form-fill-receipt')).toContainText('仅更新草稿');
    }
    await fillDraft(true);
    await expect(page.locator('#tpm_ts_title')).toHaveValue(title);
    await expect(page.locator('#tpm_ts_assignee')).toHaveValue('林晓');
    await expect(page.locator('#tpm_ts_due_date')).toHaveValue('');
    await expect(page.getByTestId('select-trigger-tpm_ts_project_id')).toHaveValue(
      fixture.projectName,
    );
    expect(await taskRows(page.request, title)).toHaveLength(0);
    await expect(page.locator('[data-testid="form-ai-fill-receipt"]')).toHaveCount(1);
    await expect(page.locator('#tpm_ts_description')).toHaveValue('检查培训手册和验收清单');
    await expect(bot).not.toContainText('Form fill data ready');
    await expect(bot).not.toContainText('tpm_ts_');
    await capture(page, 'DS04');
    await page.locator('#tpm_ts_description').scrollIntoViewIfNeeded();
    await bot.getByTestId('form-ai-fill-receipt').locator('summary').click();
    await bot.getByTestId('form-ai-fill-undo').scrollIntoViewIfNeeded();
    await capture(page, 'DS04-detail');

    const humanNote = '检查培训手册和验收清单；补充培训记录核对。';
    await page.locator('#tpm_ts_description').fill(humanNote);
    await bot.getByTestId('form-ai-fill-undo').click();
    await expect(page.locator('#tpm_ts_title')).toHaveValue('');
    await expect(page.locator('#tpm_ts_assignee')).toHaveValue('');
    await expect(page.locator('#tpm_ts_description')).toHaveValue(humanNote);
    await expect(bot.getByTestId('chat-form-fill-notice')).toContainText('已撤销');
    expect(calls).toBe(1);
    expect(await taskRows(page.request, title)).toHaveLength(0);
    await capture(page, 'DS04-undo');
    await fillDraft(false);
    expect(calls).toBe(2);
    await expect(page.locator('#tpm_ts_title')).toHaveValue(title);
    await expect(page.locator('#tpm_ts_description')).toHaveValue(humanNote);
    await expect(page.locator('#tpm_ts_due_date')).toHaveValue('');
    await capture(page, 'DS04-refill');
    page.off('request', counter);
    await page.keyboard.press(hotkey);
    await expect(bot).toBeHidden();
    const persisted = page.waitForResponse(
      (r) => r.url().includes('/execute/tpm:create_task') && r.request().method() === 'POST',
    );
    await page.getByTestId('form-btn-submit').click();
    await body(await persisted);
    expect(await taskRows(page.request, title)).toHaveLength(1);
    expect((await taskRows(page.request, title))[0].tpm_ts_description).toBe(humanNote);
    await expect(page).toHaveURL(/\/p\/tpm_task$/);
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: title })).toBeVisible();
    await capture(page, 'DS05');
  }

  await navigateToMenuByClick(page, ['AI 中心', 'AI 同事']);
  await page.getByTestId(`agent-chat-${stored.agent_code}`).click();
  const title = '客户测试环境开放跟进';
  expect(await taskRows(page.request, title)).toHaveLength(0);
  await send(
    page,
    `请为项目“${fixture.projectName}”创建任务“${title}”，负责人林晓，截止2026-11-20，完成标准为确认测试账号与访问方式并记录开放结果。请实际调用受控创建工具，由我确认。`,
  );
  const confirmation = chat.getByTestId('aurabot-confirm-card').last();
  await expect(confirmation).toBeVisible({ timeout: 150_000 });
  await expect(confirmation).toContainText(title);
  await expect(confirmation).toContainText('新建任务');
  await expect(confirmation).toContainText('负责人');
  await expect(confirmation).toContainText(fixture.projectName);
  await expect(confirmation).not.toContainText(/tpm_|Tpm Ts/);
  expect(await taskRows(page.request, title)).toHaveLength(0);
  await page.screenshot({
    animations: 'disabled',
    path: join(shots, 'DS06.png'),
    fullPage: true,
  });
  const continuation = page.waitForResponse(
    (response) =>
      response.url().includes('/api/ai/aurabot/execute') && response.request().method() === 'POST',
  );
  await confirmation.getByTestId('aurabot-confirm-approve').click();
  expect((await continuation).ok()).toBe(true);
  expect(await (await continuation).finished()).toBeNull();
  await expect(chat.getByTestId('chat-msg-agent').filter({ hasText: title })).toContainText(
    /已创建|已保存|创建成功/,
    { timeout: 90_000 },
  );
  await expect
    .poll(async () => (await taskRows(page.request, title)).length, { timeout: 90_000 })
    .toBe(1);
  const saved = (await taskRows(page.request, title))[0];
  expect(saved.tpm_ts_project_id).toBe(fixture.project);
  expect(saved.tpm_ts_assignee).toBe('林晓');
  expect(saved.tpm_ts_status).toBe('todo');
  await expect(chat).toContainText(title);
  await page.screenshot({
    animations: 'disabled',
    path: join(shots, 'DS07.png'),
    fullPage: true,
  });
  await page.reload();
  await expect(chat).toBeVisible();
  await expect(chat.getByTestId('chat-msg-agent').filter({ hasText: title })).toContainText(
    /已创建|已保存|创建成功/,
    { timeout: 30_000 },
  );
  await expect(chat.getByTestId('aurabot-confirm-approve')).toHaveCount(0);
  expect(await taskRows(page.request, title)).toHaveLength(1);
  await chat.getByTestId('chat-msg-agent').filter({ hasText: title }).scrollIntoViewIfNeeded();
  await page.screenshot({
    animations: 'disabled',
    path: join(shots, 'DS08.png'),
    fullPage: true,
  });

  await navigateToMenuByClick(page, ['AI 中心', '运行日志']);
  await page.getByRole('button', { name: '会话任务', exact: true }).click();
  const operations = page.getByTestId('conversation-task-operations');
  await operations.getByRole('textbox').fill(title);
  const listed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/admin/agent-runs/conversation-tasks?') &&
      r.url().includes(encodeURIComponent(title)),
  );
  await operations.getByRole('button', { name: '查询', exact: true }).click();
  const tasks = (await body(await listed)).data;
  expect(tasks.records.length).toBeGreaterThan(0);
  const task = tasks.records.find(
    (row: { title: string; traceId?: string }) => row.title.includes(title) && row.traceId,
  );
  expect(task).toBeTruthy();
  const row = operations.getByTestId(`conversation-task-${task.taskPid}`);
  await expect(row).toContainText('费用未知');
  await capture(page, 'DS09');
  const detailResponse = page.waitForResponse((r) =>
    r.url().endsWith(`/conversation-tasks/${task.taskPid}`),
  );
  await row.getByRole('button', { name: '联查回执' }).click();
  const operationDetail = (await body(await detailResponse)).data;
  expect(operationDetail.task.taskPid).toBe(task.taskPid);
  expect(operationDetail.traces.length).toBeGreaterThan(0);
  expect(operationDetail.task.usageCalls).toBeGreaterThan(0);
  expect(operationDetail.task.inputTokens).toBeGreaterThan(0);
  expect(operationDetail.task.knownAmount).toBeNull();
  expect(
    operationDetail.actions.some(
      (action: { command: string }) => action.command === 'tpm:create_task',
    ),
  ).toBe(true);
  const evidence = operations.getByTestId('conversation-task-detail');
  await expect(evidence.getByRole('link', { name: '查看调用 1', exact: true })).toBeVisible();
  await evidence.scrollIntoViewIfNeeded();
  await page.screenshot({
    animations: 'disabled',
    path: join(shots, 'DS10.png'),
    fullPage: true,
  });
  await evidence.getByRole('link', { name: '打开我有权访问的会话' }).click();
  await expect(chat.getByTestId('chat-msg-agent').filter({ hasText: title })).toContainText(
    /已创建|已保存|创建成功/,
  );

  await expect(chat.getByTestId('aurabot-confirm-approve')).toHaveCount(0);
  expect(await taskRows(page.request, title)).toHaveLength(1);
  await capture(page, 'DS11');
  const final = await businessSnapshot(page.request, fixture.project);
  expect(final.tasks).toHaveLength(3);
  writeFileSync(
    join(shots, 'result.json'),
    JSON.stringify(
      {
        fixture,
        agentPid,
        agentCode: stored.agent_code,
        title,
        saved,
        task,
        operationDetail,
        final,
        baseURL,
        fictional: true,
      },
      null,
      2,
    ),
  );
});
