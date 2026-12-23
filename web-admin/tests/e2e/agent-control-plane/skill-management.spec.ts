/** Real-stack UI authoring -> command persistence -> colleague binding -> governed tool execution. */
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { authenticateBffSession } from '../../helpers/bff-auth-session';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';

test.use({
  storageState: { cookies: [], origins: [] },
  locale: 'zh-CN',
  viewport: { width: 1440, height: 1000 },
});
const shots = process.env.AURA_EVIDENCE_DIR ?? 'test-results/skill-management';
const code = `skill_ui_${Date.now()}`;
const skillName = '技能目录核对';
test('SM01-07: maintain, bind and execute a skill from the AI Center menu', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  expect(baseURL).toBeTruthy();
  mkdirSync(shots, { recursive: true });
  await authenticateBffSession(
    page.context().request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  const fixture = await page.request.post(
    '/api/meta/commands/execute/acp:create_agent_definition',
    {
      data: {
        operationType: 'CREATE',
        payload: {
          agent_code: `${code}_colleague`,
          name: '技能验收同事',
          agent_type: 'copilot',
          status: 'active',
          visibility: 'private',
          skills: '["form_draft_fill"]',
        },
      },
    },
  );
  const fixtureBody = await fixture.json();
  expect(fixtureBody.code).toBe('0');
  const agentPid = fixtureBody.data.data.recordPid;
  expect(agentPid).toBeTruthy();
  await page.goto('/home');
  const skillsMenu = page.getByRole('link', { name: '技能管理', exact: true });
  if (!(await skillsMenu.isVisible()))
    await page.getByRole('button', { name: 'AI 中心', exact: true }).click();
  await page.getByRole('link', { name: '技能管理', exact: true }).click();
  await expect(page).toHaveURL(/\/p\/agent_skill$/);
  await expect(page.getByRole('button', { name: /新建|Create/ }).first()).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Execute DSL Command' })).toBeVisible();
  await expect(page.getByText('加载中...', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, 'SM01.png'), fullPage: true });
  await page
    .getByRole('button', { name: /新建|Create/ })
    .first()
    .click();
  const editor = page.getByTestId('skill-definition-editor');
  await expect(editor).toBeVisible();
  await editor.getByLabel('技能名称', { exact: true }).fill(skillName);
  await editor.getByLabel('技能标识', { exact: true }).fill(code);
  await editor.getByLabel('版本', { exact: true }).fill('1.0.0');
  await editor.getByLabel('使用状态', { exact: true }).selectOption('active');
  await editor
    .getByLabel('适用任务与边界', { exact: true })
    .fill('读取当前技能目录；不执行业务写入。');
  await editor.getByLabel('业务模型范围', { exact: true }).fill('agent_skill');
  await editor.getByRole('button', { name: '加载工具', exact: true }).click();
  await editor.getByTestId('skill-tool-list:agent_skill').check();
  await editor.getByRole('button', { name: '添加参数', exact: true }).click();
  await editor.getByLabel('参数名称', { exact: true }).fill('keyword');
  await editor.getByLabel('显示名称', { exact: true }).fill('查找技能');
  await editor.getByLabel('必填', { exact: true }).check();
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/api/meta/commands/execute/acp:create_agent_skill') &&
      response.request().method() === 'POST',
  );
  await editor.getByRole('button', { name: '保存技能', exact: true }).click();
  const savedBody = await (await saved).json();
  expect(savedBody.code, JSON.stringify(savedBody)).toBe('0');
  const skillPid = savedBody.data.data.recordPid;
  expect(skillPid).toBeTruthy();
  await expect(page).toHaveURL(new RegExp(`/p/agent_skill/edit/${skillPid}$`));
  await expect(editor.getByLabel('技能名称', { exact: true })).toHaveValue(skillName);
  await page.reload();
  await expect(editor.getByTestId('skill-tool-list:agent_skill')).toHaveCount(0);
  await expect(editor.getByTestId('skill-bound-tools')).toContainText('list:agent_skill'); // scoped tools are explicitly reloaded, never fabricated
  await expect(editor.getByLabel('技能名称', { exact: true })).toHaveValue(skillName);
  await page.screenshot({ path: path.join(shots, 'SM02.png'), fullPage: true });
  await editor.getByLabel('技能名称', { exact: true }).fill(`${skillName}·修订`);
  await editor.getByRole('button', { name: '保存技能', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '技能已保存' })).toBeVisible();
  const current = await (await page.request.get(`/api/dynamic/agent-skill/${skillPid}`)).json();
  expect(current.data.skill_name).toBe(`${skillName}·修订`);
  expect(current.data.execution_mode).toBe('template');
  expect(typeof current.data.skill_input_schema).toBe('string');
  await page.screenshot({ path: path.join(shots, 'SM03.png'), fullPage: true });
  await editor.getByRole('button', { name: '选择AI同事', exact: true }).click();
  await editor.getByLabel('AI同事', { exact: true }).selectOption(agentPid);
  await editor.getByRole('button', { name: '绑定技能', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '技能已绑定' })).toBeVisible();
  const bound = await (await page.request.get(`/api/dynamic/agent-definition/${agentPid}`)).json();
  expect(typeof bound.data.skills).toBe('string');
  expect(JSON.parse(bound.data.skills)).toContain(code);
  expect(JSON.parse(bound.data.skills)).toContain('form_draft_fill');
  await page.screenshot({ path: path.join(shots, 'SM05.png'), fullPage: true });
  await editor.getByLabel('查找技能', { exact: true }).fill(code);
  const run = editor.getByRole('button', { name: '执行一次', exact: true });
  await expect(run).toBeDisabled();
  await editor.getByLabel('我已核对输入，允许本次真实执行。', { exact: true }).check();
  const executed = page.waitForResponse((response) =>
    response.url().includes(`/api/agent/skills/${code}/execute`),
  );
  await run.click();
  const execution = await (await executed).json();
  expect(execution.code).toBe('0');
  expect(execution.data.status).toBe('SUCCESS');
  expect(execution.data.toolCallCount).toBe(1);
  expect(execution.data.actionCount).toBe(0);
  expect(execution.data.sourceToolCode).toBe('list:agent_skill');
  expect(JSON.stringify(execution.data.data)).toContain(code);
  expect(JSON.stringify(execution.data.data)).toContain(`${skillName}·修订`);
  await expect(editor.getByTestId('skill-trial-result')).toBeVisible();
  await expect(editor.getByTestId('chatbi-result-card')).toBeVisible();
  await editor.getByTestId('chatbi-result-card').scrollIntoViewIfNeeded();
  await expect(editor.getByTestId('chatbi-result-card')).toContainText(`${skillName}·修订`);
  await expect(editor.getByTestId('skill-trial-result').locator('pre')).not.toBeVisible();
  await expect(run).toBeDisabled();
  await page.screenshot({ path: path.join(shots, 'SM06.png'), fullPage: true });
  await editor.getByLabel('使用状态', { exact: true }).selectOption('deprecated');
  await editor.getByRole('button', { name: '保存技能', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '技能已保存' })).toBeVisible();
  await page.reload();
  await expect(editor.getByLabel('使用状态', { exact: true })).toHaveValue('deprecated');
  await expect(run).toBeDisabled();
  await page.screenshot({ path: path.join(shots, 'SM07.png'), fullPage: true });
});

test('SM08: a fresh member cannot discover the menu or execute managed skills', async ({
  page,
  browser,
  baseURL,
}) => {
  await authenticateBffSession(
    page.context().request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  const actor = await provisionOwnedTenantUser(page, 'skill_no_role');
  const isolated = await browser.newContext({
    baseURL,
    locale: 'zh-CN',
    storageState: { cookies: [], origins: [] },
  });
  try {
    await authenticateBffSession(isolated.request, baseURL!, actor.email, actor.password);
    const viewer = await isolated.newPage();
    await viewer.goto('/home');
    await expect(viewer.getByRole('link', { name: '技能管理', exact: true })).toHaveCount(0);
    const denied = await isolated.request.post('/api/agent/skills/dsl.query/execute', {
      data: { input: {} },
    });
    expect(denied.status()).toBe(403);
    expect(String((await denied.json()).code)).not.toBe('0');
    await viewer.screenshot({ path: path.join(shots, 'SM08.png'), fullPage: true });
  } finally {
    await isolated.close();
  }
});

test('SM09: a real approval stop is shown as pending without execution or automatic replay', async ({
  page,
  baseURL,
}) => {
  await authenticateBffSession(
    page.context().request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  const suffix = `sm_approval_${Date.now()}`;
  const name = '受控接口审批检查';
  const toolCode = `${suffix}_tool`;
  const tool = await page.request.post('/api/meta/commands/execute/acp:create_agent_tool', {
    data: {
      operationType: 'CREATE',
      payload: {
        tool_code: toolCode,
        tool_name: name,
        tool_description: 'Owned approval-only fixture; must stop before dispatch',
        tool_type: 'custom_api',
        source_type: 'custom',
        source_code: 'POST http://127.0.0.1:9/not-called',
        requires_approval: true,
        risk_level: 'high',
        tool_status: 'active',
        input_schema: JSON.stringify({ type: 'object', properties: {} }),
      },
    },
  });
  expect((await tool.json()).code).toBe('0');
  const policy = await page.request.post('/api/meta/commands/execute/acp:create_approval_policy', {
    data: {
      operationType: 'CREATE',
      payload: {
        policy_name: suffix,
        trigger_rules: JSON.stringify([{ type: 'tool_call', pattern: toolCode }]),
        approver_rules: JSON.stringify([{ type: 'role', roleCode: 'tenant_admin' }]),
        auto_approve: false,
        policy_status: 'active',
        timeout_hours: 24,
        timeout_action: 'reject',
      },
    },
  });
  expect((await policy.json()).code).toBe('0');
  const skill = await page.request.post('/api/meta/commands/execute/acp:create_agent_skill', {
    data: {
      operationType: 'CREATE',
      payload: {
        skill_code: suffix,
        skill_name: name,
        skill_level: 'atomic',
        skill_status: 'active',
        execution_mode: 'template',
        skill_tools: JSON.stringify([toolCode]),
        skill_input_schema: JSON.stringify({ type: 'object', properties: {} }),
      },
    },
  });
  const skillReceipt = await skill.json();
  expect(skillReceipt.code).toBe('0');
  await page.goto('/home');
  const menu = page.getByRole('link', { name: '技能管理', exact: true });
  if (!(await menu.isVisible()))
    await page.getByRole('button', { name: 'AI 中心', exact: true }).click();
  await menu.click();
  const row = page.locator(`tr[data-record-pid="${skillReceipt.data.data.recordPid}"]`);
  await row.getByRole('button', { name: /编辑|Edit/ }).click();
  const editor = page.getByTestId('skill-definition-editor');
  await expect(editor).toBeVisible();
  await editor.getByLabel('我已核对输入，允许本次真实执行。', { exact: true }).check();
  const response = page.waitForResponse((r) =>
    r.url().includes(`/api/agent/skills/${suffix}/execute`),
  );
  await editor.getByRole('button', { name: '执行一次', exact: true }).click();
  const output = await (await response).json();
  expect(output.code).toBe('0');
  expect(output.data.data.approvalRequired).toBe(true);
  expect(output.data.status).not.toBe('SUCCESS');
  expect(output.data.actionCount).toBe(0);
  await expect(editor.getByTestId('skill-trial-result')).toContainText('已暂停');
  await expect(editor.getByRole('button', { name: '执行一次', exact: true })).toBeDisabled();
  const pending = await (await page.request.get('/api/agent/approvals/pending')).json();
  expect(pending.code).toBe('0');
  expect(
    pending.data.some((approval: { pid: string }) => approval.pid === output.data.data.approvalPid),
  ).toBe(true);
  await page.screenshot({ path: path.join(shots, 'SM09.png'), fullPage: true });
});

test('SM04/10: native required validation and builtin read-only protection are visible from the list', async ({
  page,
  baseURL,
}) => {
  await authenticateBffSession(
    page.context().request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  await page.goto('/home');
  const menu = page.getByRole('link', { name: '技能管理', exact: true });
  if (!(await menu.isVisible()))
    await page.getByRole('button', { name: 'AI 中心', exact: true }).click();
  await menu.click();
  const builtin = page.getByRole('row').filter({ hasText: 'Execute DSL Command' });
  await expect(builtin).toBeVisible();
  await expect(builtin.getByTestId('row-action-more')).toHaveCount(0);
  await expect(builtin.getByRole('button', { name: /删除|Delete/ })).toHaveCount(0);
  await builtin.getByRole('button', { name: /编辑|Edit/ }).click();
  const editor = page.getByTestId('skill-definition-editor');
  await expect(editor.getByRole('button', { name: '保存技能', exact: true })).toBeDisabled();
  await expect(editor.getByRole('status')).toContainText('内置技能');
  await page.screenshot({ path: path.join(shots, 'SM10.png'), fullPage: true });
  await editor.getByRole('link', { name: '返回技能管理', exact: true }).click();
  await page
    .getByRole('button', { name: /新建|Create/ })
    .first()
    .click();
  let commands = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/meta/commands/execute/acp:create_agent_skill')) commands++;
  });
  await editor.getByRole('button', { name: '保存技能', exact: true }).click();
  expect(
    await editor
      .getByLabel('技能名称', { exact: true })
      .evaluate((input: HTMLInputElement) => input.validity.valueMissing),
  ).toBe(true);
  expect(commands).toBe(0);
  await page.screenshot({ path: path.join(shots, 'SM04.png'), fullPage: true });
  await editor.getByRole('link', { name: '返回技能管理', exact: true }).click();
  await expect(page).toHaveURL(/\/p\/agent_skill$/);
});

test('SM11/12: search empty state and English keyboard labels use the real menu', async ({
  page,
  baseURL,
}) => {
  await authenticateBffSession(
    page.context().request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  await page.goto('/home');
  const menu = page.getByRole('link', { name: '技能管理', exact: true });
  if (!(await menu.isVisible()))
    await page.getByRole('button', { name: 'AI 中心', exact: true }).click();
  await menu.click();
  const search = page.locator('main').getByPlaceholder('搜索...', { exact: true });
  await search.fill(`no_skill_${Date.now()}`);
  await search.press('Enter');
  await expect(page.getByText('没有匹配的技能', { exact: true })).toBeVisible();
  await expect(
    page.getByText('请调整搜索或筛选条件，也可以新建技能并绑定AI同事。', { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'SM11.png'), fullPage: true });
  await search.fill('');
  await search.press('Enter');
  if (!(await page.getByTestId('theme-toggle').isVisible())) await page.getByTestId('header-tools').click();
  await page.getByTestId('lang-toggle').getByRole('button').click();
  await page
    .getByTestId('lang-dropdown')
    .getByRole('button', { name: /English/ })
    .click();
  await expect(page.getByRole('link', { name: 'Skills', exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: /Create|New/ })
    .first()
    .click();
  const editor = page.getByTestId('skill-definition-editor');
  await expect(editor.getByLabel('Skill name', { exact: true })).toBeVisible();
  await editor.getByLabel('Skill name', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(editor.getByLabel('Skill identifier', { exact: true })).toBeFocused();
  await expect(editor).not.toContainText('ai.skills.editor.');
  await expect(page.getByRole('heading', { name: 'Create skill', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'SM12.png'), fullPage: true });
});

test('SG01-05: publish, trial, revise and restore immutable skill definitions without losing drafts', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  mkdirSync(shots, { recursive: true });
  await authenticateBffSession(
    page.request,
    baseURL!,
    DEFAULT_TEST_ACCOUNT.email,
    DEFAULT_TEST_ACCOUNT.password,
  );
  const suffix = `publication_${Date.now()}`;
  const create = await page.request.post('/api/meta/commands/execute/acp:create_agent_skill', {
    data: {
      operationType: 'CREATE',
      payload: {
        skill_code: suffix,
        skill_name: '技能发布验收',
        skill_status: 'draft',
        skill_level: 'atomic',
        skill_version: '1.0.0',
        execution_mode: 'template',
        skill_tools: JSON.stringify(['list:agent_skill']),
        prompt_template: '只读核对技能目录，不执行业务写入。',
        skill_input_schema: JSON.stringify({
          type: 'object',
          properties: { keyword: { type: 'string', title: '查找技能' } },
          required: ['keyword'],
        }),
      },
    },
  });
  const created = await create.json();
  expect(created.code, JSON.stringify(created)).toBe('0');
  const pid = created.data.data.recordPid as string;
  const api = `/api/agent/skill-definitions/${pid}`;
  const initialContract = await (
    await page.request.get(`/api/agent/skills/${suffix}/trial-definition`)
  ).json();
  expect(initialContract.data.available).toBe(false);
  await page.goto('/home');
  const menu = page.getByRole('link', { name: '技能管理', exact: true });
  if (!(await menu.isVisible()))
    await page.getByRole('button', { name: 'AI 中心', exact: true }).click();
  await menu.click();
  // The existing editor deep link opens the owned API-provisioned fixture after menu discovery.
  await page.goto(`/p/agent_skill/edit/${pid}`);
  const editor = page.getByTestId('skill-definition-editor');
  const governance = editor.getByTestId('skill-governance');
  const publish = governance.getByRole('button', { name: '发布已评审草稿', exact: true });
  await expect(publish).toBeDisabled();
  await governance.getByText(/草稿与生效版本差异/).click();
  await expect(governance).toContainText('只读核对技能目录');
  await governance.screenshot({ path: path.join(shots, 'G01-publication-review.png') });
  await governance.getByLabel('我已核对草稿差异和校验结果，确认发布供后续运行使用。').check();
  await publish.click();
  await expect(governance).toContainText('当前生效：版本 1');
  const first = await (await page.request.get(`${api}/governance`)).json();
  expect(first.code).toBe('0');
  expect(first.data.validationErrors).toEqual([]);
  const firstPid = first.data.publication.versionPid;
  const firstHash = first.data.publication.hash;
  const run = editor.getByRole('button', { name: '执行一次', exact: true });
  await editor.getByLabel('查找技能', { exact: true }).fill(suffix);
  await editor.getByLabel('我已核对输入，允许本次真实执行。').check();
  const response = page.waitForResponse(
    (r) => r.url().includes(`/skills/${suffix}/execute`) && r.request().method() === 'POST',
  );
  await run.click();
  const receipt = await (await response).json();
  expect(receipt.code).toBe('0');
  expect(receipt.data.status).toBe('SUCCESS');
  expect(receipt.data.skillVersionPid).toBe(firstPid);
  expect(receipt.data.skillVersionHash).toBe(firstHash);
  expect(receipt.data.trialAuditStatus).toBe('recorded');
  expect(receipt.data.actionCount).toBe(0);
  await expect(editor.getByTestId('skill-trial-result')).toBeVisible();
  await expect(governance).toContainText('执行成功');
  await governance.screenshot({ path: path.join(shots, 'G02-published-trial.png') });
  await editor.getByLabel('技能名称', { exact: true }).fill('技能发布验收·第二稿');
  await editor.getByLabel('操作规程', { exact: true }).fill('第二稿：仅查询当前授权目录。');
  await expect(publish).toBeDisabled();
  await editor.getByRole('button', { name: '保存技能', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '技能已保存' })).toBeVisible();
  const unchanged = await (await page.request.get(`${api}/governance`)).json();
  expect(unchanged.data.publication.versionPid).toBe(firstPid);
  expect(unchanged.data.changes.prompt_template.draft).toBe('第二稿：仅查询当前授权目录。');
  await governance.getByLabel('我已核对草稿差异和校验结果，确认发布供后续运行使用。').check();
  await publish.click();
  await expect(governance).toContainText('当前生效：版本 2');
  const second = await (await page.request.get(`${api}/governance`)).json();
  expect(second.data.publication.hash).not.toBe(firstHash);
  await governance
    .locator('li')
    .filter({ hasText: /版本\s*1.*发布/ })
    .getByRole('button', { name: '查看并评审此版本' })
    .click();
  await expect(governance.getByTestId('skill-version-preview')).toContainText('只读核对技能目录');
  await governance.getByTestId('skill-version-preview').getByText('执行指导', { exact: true }).click();
  await governance.screenshot({ path: path.join(shots, 'G03-rollback-review.png') });
  await governance.getByLabel('我已核对目标历史版本，确认切换生效版本并保留草稿。').check();
  await governance.getByRole('button', { name: '回退到已评审版本' }).click();
  await expect(governance).toContainText('当前生效：版本 3');
  const restored = await (await page.request.get(`${api}/governance`)).json();
  expect(restored.data.publication.hash).toBe(firstHash);
  expect(restored.data.publication.versionPid).not.toBe(firstPid);
  const draft = await (await page.request.get(`/api/dynamic/agent-skill/${pid}`)).json();
  expect(draft.data.skill_name).toBe('技能发布验收·第二稿');
  expect(draft.data.prompt_template).toBe('第二稿：仅查询当前授权目录。');
  await page.reload();
  await expect(governance).toContainText('当前生效：版本 3');
  await expect(governance).toContainText('执行成功');
  await expect(editor.getByLabel('技能名称', { exact: true })).toHaveValue('技能发布验收·第二稿');
  await governance.screenshot({ path: path.join(shots, 'G04-retained-draft-and-history.png') });
  // Two actual simultaneous decisions from one reviewed version: exactly one can win.
  const decision = {
    expectedDraftHash: restored.data.draftHash,
    expectedPublishedVersion: restored.data.publication.versionPid,
    description: 'Owned concurrent publication check',
  };
  const decisions = await Promise.all([
    page.request.post(`${api}/publish`, { data: decision }),
    page.request.post(`${api}/publish`, { data: decision }),
  ]);
  expect(decisions.map((r) => r.status()).sort()).toEqual([200, 409]);
  const final = await (await page.request.get(`${api}/governance`)).json();
  expect(final.data.versions).toHaveLength(4);
  expect(final.data.trials).toHaveLength(1);
  expect(final.data.trials[0].schemaSnapshot.versionPid).toBe(firstPid);
  expect(final.data.trials[0].schemaSnapshot).not.toHaveProperty('input');
  expect(final.data.trials[0].schemaSnapshot).not.toHaveProperty('output');
  await test
    .info()
    .attach('publication-identity', {
      body: JSON.stringify(
        { pid, firstPid, firstHash, first: first.data, restored: restored.data, final: final.data },
        null,
        2,
      ),
      contentType: 'application/json',
    });
});
