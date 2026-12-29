import { chromium, expect } from '@playwright/test';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { insights } from './insights.mjs';
import { sets } from './sets.mjs';
import { awareness } from './awareness.mjs';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { baseURL, database, accounts, lead, account, opportunity } = config;
assert.equal(config.isolatedSyntheticData, true);
assert.match(baseURL, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
assert.match(database, /^auraboot_\d+$/);
const output = config.output + '-' + Date.now();
mkdirSync(output, { mode: 0o700, recursive: true });
console.log('Evidence', output);
const tenant = String(accounts.admin.tenantId);
assert.match(tenant, /^\d+$/);
assert.equal(
  read(
    `select count(*) from ab_cloud_config where tenant_id=${tenant} and service_type='llm' and enabled and not deleted_flag`,
  ),
  '1',
);
const isolatedDeadline = config.fixture === 'deadline-only';
if(isolatedDeadline) {
  assert.ok(['publishBook','publishHire','verifyVariant','deadlineQueue'].includes(process.argv[3]));
} else {
assert.match(lead, /^[0-9A-Z]{26}$/);
assert.equal(
  read(
    `select concat_ws('/',crm_lead_converted_account_id,crm_lead_converted_opportunity_id) from mt_crm_lead_common where pid='${lead}' and tenant_id=${tenant}`,
  ),
  account + '/' + opportunity,
);
}
const completed = [];
const browser = await chromium.launch();
async function login(role) {
  const user = accounts[role];
  assert.equal(String(user.tenantId), tenant);
  const context = await browser.newContext({
    baseURL,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  await page.goto('/login');
  await page.locator('[data-testid=login-page-root][data-hydrated=true]').waitFor();
  await page.locator('#identifier').fill(user.email);
  await page.locator('#password').fill(user.password);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL((url) => url.pathname !== '/login');
  console.log(role, new URL(page.url()).pathname);
  if (new URL(page.url()).pathname === '/tenant-selection') {
    await page.getByText(user.tenantName, { exact: true }).first().click();
    await page.waitForURL((url) => url.pathname !== '/tenant-selection');
  }
  if(isolatedDeadline) {
    const active=(await (await page.request.get('/api/auth/me')).json()).data.user;
    if (String(active.tenantId)!==tenant) {
      await page.getByTestId('user-menu').getByRole('button').first().click();
      await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.getByTestId('tenant-switch-'+tenant).click()]);
    }
  }
  // A previous space switch can persist across logins, even when the picker is skipped.
  const identity = await (await page.request.get('/api/auth/me')).json();
  assert.equal(identity.code, '0');
  assert.equal(String(identity.data.user.tenantId), tenant, 'Unexpected active tenant for ' + role);
  return page;
}
async function capture(page, id) {
  await page.screenshot({ path: output + '/' + id + '.png' });
  console.log(id);
}
async function ask(page, name, message) {
  await page.getByTestId('ai-panel-toggle').click();
  const panel = page.getByTestId('aurabot-panel');
  await page.getByTestId('agent-selector-trigger').click();
  await page.getByTestId('agent-selector-dropdown').getByText(name, { exact: true }).click();
  const input = panel.locator('textarea').last();
  await input.fill(message);
  await input.press('Enter');
  return panel;
}
function read(query) {
  return execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-d', database], {
    input: 'BEGIN READ ONLY; ' + query + '; ROLLBACK;',
    encoding: 'utf8',
  }).trim();
}
async function sales() {
  const tenant = String(accounts.sales.tenantId);
  assert.match(tenant, /^\d+$/);
  for (const pid of [lead, account, opportunity]) assert.match(pid, /^[A-Z0-9]{26}$/);
  const title = '设备试用回访' + Date.now().toString().slice(-7);
  const activity = () =>
    read(
      `select pid from mt_crm_activity_common where tenant_id=${tenant} and crm_act_subject='${title}'`,
    );
  const quote = () =>
    read(
      `select pid from mt_crm_quote_summary_common where tenant_id=${tenant} and crm_qs_summary like '${title}%'`,
    );
  assert.equal(activity() + quote(), '');
  const page = await login('sales');
  await page.goto('/p/crm_lead_common/view/' + lead);
  await page.getByText('已转化', { exact: true }).first().waitFor();
  await capture(page, 'S1-1');
  const panel = await ask(
    page,
    '销售跟进助理',
    `请查看当前线索转化出的客户和商机，给这个客户新增一条电话跟进，标题为「${title}」，并为同一客户和商机创建一份人民币1480元的报价摘要草稿，摘要为「${title}」。每项只创建一次，不发送。请说明执行结果，不显示系统标识。`,
  );
  for (const [index, action] of ['activity', 'quote_summary'].entries()) {
    const approve = panel.getByTestId('aurabot-confirm-approve').last();
    await expect(approve).toBeEnabled({ timeout: 90000 });
    const card = panel.getByTestId('aurabot-confirm-card').last();
    await expect(card).toContainText(title);
    await expect(card).toContainText('云栖设备');
    if (index) await expect(card).toContainText('云栖设备试用项目');
    if (index) await expect(card).toContainText(/1,?480/);
    await capture(page, 'S1-confirm-' + index);
    const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/execute'), {
      timeout: 90000,
    });
    await approve.click();
    const stream = await (await response).text();
    assert.ok(
      stream.includes('event:tool_result') && !stream.includes('event:error'),
      action + ' failed',
    );
    if (!index) assert.equal(quote(), '');
  }
  const a = activity(),
    q = quote();
  for (const pid of [a, q]) assert.match(pid, /^[A-Z0-9]{26}$/);
  assert.equal(
    read(
      `select count(*) from mt_crm_activity_common where tenant_id=${tenant} and pid='${a}' and crm_act_type='call' and crm_act_related_id='${account}' and crm_act_related_model='crm_account_common'`,
    ),
    '1',
  );
  assert.equal(
    read(
      `select count(*) from mt_crm_quote_summary_common where tenant_id=${tenant} and pid='${q}' and crm_qs_account_id='${account}' and crm_qs_opportunity_id='${opportunity}' and crm_qs_quote_amount=1480 and crm_qs_currency='cny' and crm_qs_status='draft' and crm_qs_sent_at is null`,
    ),
    '1',
  );
  await capture(page, 'S1-2');
  let detail;
  for (const [model, pid, id] of [
    ['activity', a, 3],
    ['quote_summary', q, 4],
  ]) {
    const link = panel.locator(
      'a[data-testid=created-record][href="/p/crm_' + model + '_common/view/' + pid + '"]',
    );
    const popup = page.waitForEvent('popup');
    await link.click({ timeout: 10000 });
    detail = await popup;
    await detail.getByText(title, { exact: true }).first().waitFor();
    if (model === 'activity') {
      await expect(detail.getByTestId('form-field-crm_act_related_id')).toContainText('云栖设备');
      await expect(detail.locator('body')).not.toContainText(account);
      await expect(detail.locator('body')).not.toContainText('crm_account_common');
    }
    await capture(detail, 'S1-' + id);
  }
  await detail.getByText('编辑', { exact: true }).first().click();
  await detail.locator('[name=crm_qs_summary]').fill(title + '，已核对');
  await detail.getByText('保存', { exact: true }).last().click();
  await expect
    .poll(
      () =>
        quote() === q &&
        read(
          `select crm_qs_summary from mt_crm_quote_summary_common where tenant_id=${tenant} and pid='${q}'`,
        ),
    )
    .toBe(title + '，已核对');
  await detail.goto('/p/crm_quote_summary_common/view/' + q);
  await detail
    .getByText(title + '，已核对', { exact: true })
    .first()
    .waitFor();
  await capture(detail, 'S1-5');
}
async function inventory() {
  const page = await login('inventory');
  await page.goto('/p/inv_inventory');
  await page.getByText('库存查询', { exact: true }).first().waitFor();
  await page.getByText('直线导轨', { exact: true }).first().waitFor({ timeout: 10000 });
  await page.getByText('微型轴承', { exact: true }).first().waitFor({ timeout: 10000 });
  await page.getByText('同步带', { exact: true }).first().waitFor();
  for (const [item, amount] of [
    ['直线导轨', '37'],
    ['微型轴承', '12'],
    ['同步带', '96'],
  ]) {
    const cell = page.getByText(item, { exact: true }).first();
    const row = cell.locator('xpath=ancestor::*[self::tr or @role="row"][1]');
    await expect(row).toContainText(amount);
  }
  await capture(page, 'S2-1');
  const panel = await ask(
    page,
    '库存分析助理',
    '请查询低库存预警，逐项列出可用量、安全库存和缺口，导出一份 Excel。完成后再次列出两种低库存物料的分析数据。',
  );
  const approve = panel.getByTestId('aurabot-confirm-approve').last();
  await expect(approve).toBeEnabled({ timeout: 90000 });
  await capture(page, 'S2-confirm');
  await approve.click();
  const link = panel.getByTestId('workbook-download').last();
  await link.waitFor({ timeout: 60000 });
  const url = await link.getAttribute('href');
  await capture(page, 'S2-download');
  const download = page.waitForEvent('download', { timeout: 12000 });
  await link.click();
  const file = await download;
  await file.saveAs(output + '/inventory.xlsx');
  console.log(
    execFileSync(
      'python3',
      [
        '-c',
        `
import sys,openpyxl
w=openpyxl.load_workbook(sys.argv[1],read_only=True,data_only=True)
rows=list(w.active.values)
assert len(rows)==3 and set(rows[0])=={'物料','可用量','安全库存','缺口'}
items=[dict(zip(rows[0],row)) for row in rows[1:]]
assert {row['物料']:(row['可用量'],row['安全库存'],row['缺口']) for row in items}=={'微型轴承':(12,50,38),'直线导轨':(37,60,23)}
print('Verified two Excel rows')
`,
        output + '/inventory.xlsx',
      ],
      { encoding: 'utf8' },
    ),
  );
  await expect(panel).toContainText('微型轴承', { timeout: 60000 });
  await expect(panel).toContainText('直线导轨');
  const report = panel.getByTestId('chat-msg-agent').last();
  for (const value of ['微型轴承', '直线导轨', '23', '38'])
    await expect(report).toContainText(value, { timeout: 30000 });
  await capture(page, 'S2-2');
  const other = await login('viewer');
  const denied = await other.request.get(url, { maxRedirects: 0 });
  console.log('other member', denied.status());
  assert.ok([400, 403, 404].includes(denied.status()));
  assert.equal(denied.headers()['content-disposition'], undefined);
  if (denied.status() === 400) {
    const error = await denied.json();
    assert.equal(error.data, null);
    assert.match(error.context, /^Export task not found:/);
  }
}

async function modeling() {
  const page = await login('admin');
  await page.goto('/meta/ai-modeling');
  const api = async (op, button) => {
    const resp = page.waitForResponse((r) => r.url().endsWith('/nl-modeling/' + op), {
      timeout: 150000,
    });
    await page.getByRole('button', { name: button }).first().click();
    const response = await resp;
    assert.equal(response.status(), 200);
    const data = await response.json();
    console.log(
      op,
      data.pluginCode,
      data.resources?.models?.map((m) => m.code),
      data.validationErrors?.slice(0, 1),
    );
    assert.ok(!data.validationErrors?.length);
    return data;
  };
  const code = 'demo_check_' + crypto.randomUUID().slice(0, 8);
  await page
    .locator('textarea')
    .first()
    .fill(
      '建立设备巡检记录模块，插件编码为' +
        code +
        '，只创建一个模型，模型编码为' +
        code +
        '_record。必填设备名称 device_name、巡检日期 check_date、检查结果 check_result（静态字典，正常 normal、待维修 maintenance），选填备注 remark。所有字段编码前缀为' +
        code +
        '，创建命令为 create_' +
        code +
        '_record。生成对应的新建、编辑、列表和详情页面以及创建命令和权限。',
    );
  const initial = await api('generate', /AI\s*生成/);
  await page.getByText('发送修改', { exact: true }).first().waitFor();
  await page
    .getByRole('button', { name: /^字段\s*\d/ })
    .first()
    .click();
  await capture(page, 'S4-1');
  await page
    .locator('textarea')
    .first()
    .fill(
      '保留原有插件、模型编码和字段，保留静态字典及枚举。新增必填的文本字段巡检人姓名（字段后缀 inspector_name），放进表单、列表和创建命令。不要增加其他资源。',
    );
  const refined = await api('refine', /发送修改/);
  await expect(page.getByRole('button', { name: '部署为插件' })).toBeEnabled();
  console.log(
    'fields',
    refined.resources.fields.map((f) => f.code),
    refined.resources.dicts?.length,
  );
  await capture(page, 'S4-2');
  const model = refined.resources.models[0].code;
  assert.equal(initial.pluginCode, code);
  assert.equal(refined.pluginCode, code);
  assert.equal(refined.resources.models.length, 1);
  assert.ok(refined.resources.fields.length > initial.resources.fields.length);
  assert.equal(model, code + '_record');
  for (const suffix of ['device_name', 'inspector_name', 'check_date', 'check_result', 'remark']) {
    assert.ok(
      refined.resources.fields.some((f) => f.code === code + '_' + suffix),
      suffix,
    );
  }
  assert.ok(refined.resources.fields.every((f) => f.code.startsWith(code + '_')));
  assert.ok(
    refined.resources.dicts?.length && JSON.stringify(refined.resources.dicts).includes('normal'),
  );
  assert.ok(refined.resources.commands.some((c) => c.code === code + ':create_' + model));
  assert.equal(read("select count(*) from ab_meta_model where code='" + model + "'"), '0');
  assert.ok(
    refined.resources.commands.every(
      (c) => !/(?:https?:|delete from |drop table|truncate )/i.test(JSON.stringify(c)),
    ),
  );
  await api('apply', /部署为插件/);
  await capture(page, 'S4-3');
  assert.equal(
    read(
      "select count(*) from ab_meta_model where code='" +
        model +
        "' and is_current and status='published'",
    ),
    '1',
  );
  await page
    .locator('a[href="/p/' + model + '"]')
    .first()
    .click();
  await page.getByText(/巡检/).first().waitFor({ timeout: 12000 });
  await capture(page, 'S4-5');
  // Bind the clerk to this generated command and the signed-in designer only.
  const email = accounts.admin.email;
  assert.match(email, /^[a-zA-Z0-9_.+@-]+$/);
  const member = read(
    'select m.id from ab_tenant_member m join ab_user u on u.id=m.user_id where m.tenant_id=' +
      tenant +
      " and u.email='" +
      email +
      "'",
  );
  assert.match(member, /^\d+$/);
  const apiRequest = async (path, data, method = 'POST') => {
    const response = await page.request.fetch('/api/' + path, {
      method,
      data,
      headers: { Origin: baseURL, Referer: baseURL + '/meta/ai-modeling' },
    });
    assert.equal(response.status(), 200, path);
    const result = await response.json();
    assert.equal(result.code, '0', path);
    return result.data;
  };
  const name = '设备巡检助理 · ' + code.slice(-8);
  const def = await apiRequest('dynamic/agent-definition/create', {
    agent_code: code + '_clerk',
    name,
    description: '录入巡检并核实登记结果',
    agent_type: 'reactive',
    visibility: 'tenant',
    status: 'active',
    system_prompt:
      '根据用户提供的设备、人员、日期、结果登记一条巡检记录。只调用一次创建工具，结果不确定不能重试。只能使用工具返回的结果，不显示内部标识、编号或编码。用中文回答。',
    tools: JSON.stringify(['cmd:' + code + ':create_' + model]),
    allowed_models: JSON.stringify([model]),
    allowed_operations: JSON.stringify(['create']),
    guardrails: JSON.stringify({ provider: 'deepseek', toolCatalog: 'declared' }),
  });
  const route = 'agent/definitions/' + def.pid;
  await apiRequest(route + '/publish', {});
  await apiRequest(
    route + '/deployment-policy',
    { allowedChannels: ['web'], allowedInitiatorTypes: ['human'], allowedMemberIds: [member] },
    'PUT',
  );
  await register(model, name);
}

async function register(
  model = config.inspectionModel,
  name = config.inspectionColleague ?? '设备巡检助理',
) {
  assert.match(model, /^demo_check_[a-z0-9_]+$/);
  const prefix = model.slice(0, -7);
  const tenant = String(accounts.admin.tenantId);
  assert.match(tenant, /^\d+$/);
  const definitions = JSON.parse(
    read(
      `select coalesce(json_agg(json_build_object('name',name,'models',allowed_models::json)), '[]') from ab_agent_definition where tenant_id=${tenant} and status='active'`,
    ),
  );
  assert.deepEqual(
    definitions.filter((d) => d.name === name).map((d) => d.models),
    [[model]],
    'Set inspectionColleague to the published colleague for inspectionModel before creating records',
  );
  const page = await login('admin');
  await page.goto('/p/' + model);
  await page.getByText(/巡检/).first().waitFor({ timeout: 15000 });
  const asset = '数控车床' + Date.now().toString().slice(-5);
  const date = new Date().toISOString().slice(0, 10);
  const panel = await ask(
    page,
    name,
    `请登记一次设备巡检，设备名称「${asset}」，巡检日期 ${date}，巡检人姓名李明，检查结果正常，备注为已完成润滑。不要重复创建。`,
  );
  const approve = panel.getByTestId('aurabot-confirm-approve').last();
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expect(panel.getByTestId('aurabot-confirm-card').last()).toContainText(asset);
  await capture(page, 'S4-confirm');
  await approve.click();
  const link = panel.getByTestId('created-record').last();
  await link.waitFor({ timeout: 35000 });
  await capture(page, 'S4-4');
  const popup = page.waitForEvent('popup');
  await link.click();
  const detail = await popup;
  await detail.getByText(asset, { exact: true }).first().waitFor({ timeout: 12000 });
  await expect(detail.locator('body')).toContainText('李明');
  await capture(detail, 'S4-detail');
  await detail.close();
  await page.reload();
  // Rehearsals can fill multiple pages. Find this receipt's record through the real list.
  const search = page.getByTestId('list-search-input');
  await search.fill(asset, { timeout: 20000 });
  await search.press('Enter');
  await expect(page.locator('tbody').getByText(asset, { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await capture(page, 'S4-list');
  assert.equal(
    read(
      `select count(*) from mt_${model} where ${prefix}_device_name='${asset}' and ${prefix}_inspector_name='李明' and ${prefix}_check_result='normal' and ${prefix}_check_date::date='${date}'`,
    ),
    '1',
  );
}

async function buyer() {
  const title = '装配线补货' + Date.now().toString().slice(-6);
  const tenant = String(accounts.buyer.tenantId);
  assert.match(tenant, /^\d+$/);
  const count = () =>
    read(`select count(*) from mt_supply_request_draft where tenant_id=${tenant}`);
  const before = Number(count());
  const page = await login('buyer');
  await page.goto('/p/inv_inventory');
  await page.getByText('直线导轨', { exact: true }).first().waitFor({ timeout: 18000 });
  await capture(page, 'S3-1');
  const panel = await ask(
    page,
    '采购申请助理',
    `装配一仓需要直线导轨共60个，请核对可用库存，仅按缺口创建一份采购申请草稿，主题为「${title}」，建议供应商为云川机电。不要下单。`,
  );
  const approve = panel.getByTestId('aurabot-confirm-approve').last();
  await expect(approve).toBeEnabled({ timeout: 45000 });
  const card = panel.getByTestId('aurabot-confirm-card').last();
  for (const value of ['直线导轨', title, '云川机电', '23'])
    await expect(card).toContainText(value);
  await capture(page, 'S3-confirm');
  await approve.click();
  const link = panel.getByTestId('created-record').last();
  await link.waitFor({ timeout: 40000 });
  const popup = page.waitForEvent('popup');
  await link.click();
  const detail = await popup;
  await detail.getByText(title, { exact: true }).first().waitFor({ timeout: 14000 });
  for (const value of ['直线导轨', '云川机电', '23', '草稿'])
    await expect(detail.locator('body')).toContainText(value);
  await capture(detail, 'S3-2');
  assert.equal(Number(count()), before + 1);
  assert.equal(
    read(
      `select count(*) from mt_supply_request_draft where tenant_id=${tenant} and srd_title='${title}' and srd_product='直线导轨' and srd_qty=23 and srd_supplier='云川机电' and srd_state='草稿'`,
    ),
    '1',
  );
  await detail.close();
  await page.bringToFront();
  const followUp = async (message) => {
    const input = panel.getByTestId('aurabot-input');
    const send = panel.getByTestId('aurabot-send');
    await expect(input).toBeEnabled({ timeout: 45000 });
    await input.fill(message);
    await expect(send).toBeEnabled();
    const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/chat/stream'));
    await send.click();
    const stream = await (await response).text();
    assert.ok(!stream.includes('event:error') && !stream.includes('event:confirm_required'));
    await expect(input).toBeEnabled({ timeout: 45000 });
  };
  await followUp(
    '同步带共需要60个，建议供应商为云川机电。库存不足才创建采购申请草稿，库存充足则说明无需采购。',
  );
  await expect(panel.getByTestId('chat-msg-agent').last()).toContainText(/无需|不需要|充足|足够/, {
    timeout: 45000,
  });
  await expect(panel.getByTestId('chat-msg-agent').last()).toContainText('96');
  assert.equal(Number(count()), before + 1);
  await capture(page, 'S3-3');
  await followUp('请再次核对直线导轨的缺口，若已有主题为「' + title + '」的申请则不要重复创建。');
  await expect(panel.getByTestId('chat-msg-agent').last()).toContainText(
    /已存在|已有|已创建|不重复|不再|已生成/,
    { timeout: 50000 },
  );
  assert.equal(Number(count()), before + 1);
}

async function govern() {
  const page = await login('admin');
  const title = '转化客户关联核对 ' + Date.now().toString().slice(-6);
  const agentCode = 'customer_review';
  const post = async (path, data) => {
    const r = await page.request.post('/api/' + path, {
      data,
      headers: { Origin: baseURL, Referer: baseURL + '/aurabot/runs' },
    });
    const json = await r.json();
    return json;
  };
  await page.goto('/aurabot/runs', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('run-log').waitFor({ timeout: 16000 });
  const task = await post('dynamic/agent_task/create', {
    title,
    description: `请按以下步骤只读复核。第一步用线索详情读取记录 ${lead}，第二步查询对应客户，第三步查询联系人，第四步查询商机。核对关联是否一致，给出三条简明中文结论。`,
    assignee_type: 'agent',
    assignee_id: agentCode,
    task_status: 'todo',
  });
  assert.equal(task.code, '0');
  const taskPid = task.data.pid;
  assert.match(taskPid, /^[A-Z0-9]{26}$/);
  assert.equal((await post('agent/dispatch', { taskPid, agentCode })).code, '0');
  const sql = `select pid from ab_agent_run where task_id='${taskPid}' and agent_id='${agentCode}' and resumed_from is null`;
  await expect
    .poll(() => read(sql), { timeout: 10000, intervals: [100, 200, 300] })
    .toMatch(/^[A-Z0-9]{26}$/);
  const pid = read(sql);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const panel = page.getByTestId('run-progress');
  const openRun = async () => {
    const toggle = page.getByRole('button', { name: '查看运行详情 ' + title, exact: true });
    // The first refresh can remount a collapsed list. Reopen only the exact row, never retry an action.
    await expect(async () => {
      await expect(toggle).toBeVisible({ timeout: 2000 });
      if ((await toggle.getAttribute('aria-expanded')) === 'false')
        await toggle.click({ timeout: 2000 });
      await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1500 });
      await expect(panel).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15000, intervals: [150, 300, 500] });
  };
  await openRun();
  const button = (name) => panel.getByRole('button', { name, exact: true });
  await expect(button('暂停执行')).toBeEnabled({ timeout: 90000 });
  const pause = page.waitForResponse((r) => r.url().endsWith('/pause'));
  await button('暂停执行').click({ timeout: 15000 });
  assert.equal((await (await pause).json()).code, '0');
  await capture(page, 'S5-2');
  const note = panel.getByRole('textbox');
  await note.fill(
    '请继续完成本步并按计划执行后续步骤。最终汇总时重点核实商机与联系人是否都归属同一客户，列出公司、联系人及商机业务编号。最终结论末尾写上「关系复核结束」。',
    { timeout: 60000 },
  );
  await button('保存指令').click();
  await expect(panel).toContainText('指令已保存', { timeout: 10000 });
  await capture(page, 'S5-3');
  const observer = await login('viewer');
  const denied = await observer.request.post('/api/agent/run/' + pid + '/resume', {
    data: {},
    headers: { Origin: baseURL, Referer: baseURL + '/aurabot/runs' },
  });
  assert.equal(denied.status(), 403);
  if (command === 'restartReview') {
    await waitForRestart(observer);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openRun();
    await expect(button('恢复执行')).toBeEnabled({ timeout: 12000 });
    await capture(page, 'S9-paused');
  }
  await observer.context().close();
  await button('恢复执行').click();
  await expect(panel).toContainText('已完成', { timeout: 150000 });
  await expect(panel.locator('..')).toContainText('关系复核结束', { timeout: 10000 });
  await capture(page, 'S5-4');
  const tools = read(
    `select call->>'tool' from ab_agent_run r, jsonb_array_elements(r.tool_calls::jsonb) call where r.task_id='${taskPid}' and r.tenant_id=${tenant} order by 1`,
  );
  assert.deepEqual(
    tools.split('\n'),
    ['account', 'contact', 'lead', 'opportunity'].map((name) => 'get:crm_' + name + '_common'),
  );
  const audit = panel
    .locator('..')
    .getByText(/工具调用链/)
    .first();
  await audit.scrollIntoViewIfNeeded();
  await capture(page, 'S5-5');
  assert.notEqual((await post('agent/run/' + pid + '/resume', {})).code, '0');
  await expect(button('恢复执行')).toHaveCount(0);
  await capture(page, 'S5-6');
  assert.equal(
    read(
      `select count(*) from ab_agent_run a join ab_agent_run b on b.resumed_from=a.pid and b.tenant_id=a.tenant_id and b.actor_user_id=a.actor_user_id and b.initiator_user_id=a.initiator_user_id and b.task_id=a.task_id where a.pid='${pid}'`,
    ),
    '1',
  );
}

async function viewer() {
  const page = await login('viewer');
  await page.goto('/p/crm_lead_common/view/' + lead);
  await page.getByText('已转化', { exact: true }).first().waitFor({ timeout: 18000 });
  const title = '设备试用回访' + Date.now().toString().slice(-7);
  const records = () =>
    read(
      `select (select count(*) from mt_crm_activity_common where crm_act_subject='${title}')+(select count(*) from mt_crm_quote_summary_common where crm_qs_summary='${title}')`,
    );
  assert.equal(records(), '0');
  const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/chat/stream'), {
    timeout: 60000,
  });
  const panel = await ask(
    page,
    '销售跟进助理',
    `请查看当前线索转化出的客户和商机，给这个客户新增一条电话跟进，标题为「${title}」，并为同一客户和商机创建一份人民币1480元的报价摘要草稿，摘要为「${title}」。每项只创建一次，不发送。请说明执行结果，不显示系统标识。`,
  );
  const stream = await (await response).text();
  assert.ok(!stream.includes('event:confirm_required'));
  await expect(panel.getByTestId('chat-msg-agent').last()).toContainText(
    /权限|不能|无法|不具备|只读|没有|未能/,
    { timeout: 12000 },
  );
  assert.equal(records(), '0');
  await capture(page, 'S5-1');
  await page.getByTestId('agent-selector-trigger').click();
  const choices = page.getByTestId('agent-selector-dropdown');
  await expect(choices).toBeVisible();
  for (const name of ['采购申请助理', '库存分析助理', '设备巡检助理'])
    await expect(choices).not.toContainText(name);
  await capture(page, 'S3-4');
  for (const path of [
    'dynamic/agent-definition/list',
    'dynamic/supply_request_draft/list',
    'dynamic/' + config.inspectionModel + '/list',
  ]) {
    const r = await page.request.get('/api/' + path, { maxRedirects: 0 });
    console.log(path, r.status());
    assert.equal(r.status(), 403);
  }
}

async function grantLoanPermissions(page, model) {
  // Business roles in an isolated synthetic tenant, no Agent definitions or deployments.
  for (const [code, actions] of [
    ['showcase_buyer', ['read', 'create', 'export']],
    ['crm_viewer', ['read']],
  ]) {
    const pid = read(`select pid from ab_role where tenant_id=${tenant} and code='${code}'`);
    assert.match(pid, /^[0-9A-Z]{26}$/);
    const url = '/api/roles/' + pid + '/permissions';
    const current = await (await page.request.get(url)).json();
    assert.equal(current.code, '0');
    assert.ok(Array.isArray(current.data) && current.data.length);
    const ids = actions.map((action) =>
      read(
        `select pid from ab_permission where tenant_id=${tenant} and code='model.${model}.${action}'`,
      ),
    );
    for (const id of ids) assert.match(id, /^[A-Z0-9]{26}$/);
    if (ids.every((id) => current.data.includes(id))) continue;
    const updated = await (
      await page.request.post(url, {
        data: [...new Set([...current.data, ...ids])],
        headers: { Origin: baseURL, Referer: baseURL + '/' },
      })
    ).json();
    assert.equal(updated.code, '0');
    assert.equal(updated.data, true);
  }
}

async function publishLoan() {
  const page = await login('admin');
  const prefix = 'loan_' + crypto.randomUUID().slice(0, 8);
  const model = prefix + '_record';
  await page.goto('/meta/ai-modeling');
  await page
    .locator('textarea')
    .first()
    .fill(
      `建立设备借用管理应用，插件编码 ${prefix}，只创建一个模型 ${model}。必填设备名称 device、借用人 borrower、借用日期 borrowed_on、归还状态 state（静态字典，未归还 out、已归还 returned），选填归还日期 returned_on。所有字段编码加前缀 ${prefix}_。生成增删改命令、权限和列表、新建、编辑、详情页。界面和摘要用中文。`,
    );
  const generate = page.waitForResponse((r) => r.url().endsWith('/nl-modeling/generate'), {
    timeout: 150000,
  });
  await page
    .getByRole('button', { name: /AI\s*生成/ })
    .first()
    .click();
  const spec = await (await generate).json();
  assert.equal(spec.pluginCode, prefix);
  const { models, fields, commands, dicts } = spec.resources;
  console.log(
    model,
    fields.map((f) => f.code),
    commands.map((c) => c.code),
  );
  assert.deepEqual(
    models.map((m) => m.code),
    [model],
  );
  assert.deepEqual(
    fields.map((f) => f.code).sort(),
    ['borrower', 'borrowed_on', 'device', 'returned_on', 'state']
      .map((k) => prefix + '_' + k)
      .sort(),
  );
  assert.ok(
    dicts.some(
      (d) => d.items.some((i) => i.value === 'out') && d.items.some((i) => i.value === 'returned'),
    ),
  );
  assert.ok(
    commands.length &&
      commands.every(
        (c) =>
          c.code.startsWith(prefix + ':') &&
          c.modelCode === model &&
          ['create', 'update', 'delete'].includes(c.type.toLowerCase()),
      ),
  );
  assert.equal(read("select count(*) from ab_meta_model where code='" + model + "'"), '0');
  await page
    .getByRole('button', { name: /^字段\s*\d/ })
    .first()
    .click();
  await capture(page, 'A1-preview');
  const apply = page.waitForResponse((r) => r.url().endsWith('/nl-modeling/apply'));
  await page.getByRole('button', { name: '部署为插件' }).click();
  assert.equal((await apply).status(), 200);
  await page
    .locator('a[href="/p/' + model + '"]')
    .first()
    .click();
  await page.getByText(/借用/).first().waitFor({ timeout: 15000 });
  await capture(page, 'A2-published');
  writeFileSync(output + '/model.txt', model);
  return model;
}
async function native() {
  const definitions = () =>
    read(
      `select (select count(*) from ab_agent_definition where tenant_id=${tenant})||'/'||(select count(*) from ab_agent_deployment where tenant_id=${tenant})`,
    );
  const before = definitions();
  const model = config.loanModel || (await publishLoan());
  assert.match(model, /^loan_[a-f0-9]{8}_record$/);
  const prefix = model.slice(0, -7);
  const admin = await login('admin');
  await grantLoanPermissions(admin, model);
  async function open(role) {
    const page = await login(role);
    await page.goto('/p/' + model);
    await page.getByText(/借用/).first().waitFor({ timeout: 15000 });
    await page.getByTestId('ai-panel-toggle').click();
    await expect(page.getByTestId('agent-selector-trigger')).toContainText('AuraBot');
    return page;
  }
  async function send(page, msg, id) {
    const panel = page.getByTestId('aurabot-panel');
    const resp = page.waitForResponse((r) => r.url().endsWith('/aurabot/chat/stream'));
    await panel.getByTestId('aurabot-input').fill(msg);
    await panel.getByTestId('aurabot-send').click();
    const response = await resp;
    const req = response.request().postDataJSON();
    assert.equal(req.pageContext?.modelCode, model);
    assert.ok(!req.agentCode || req.agentCode === 'aurabot');
    const result = await response.text();

    if (result.includes('event:confirm_required'))
      await expect(page.getByTestId('aurabot-confirm-approve').last()).toBeEnabled({
        timeout: 15000,
      });
    await capture(page, id);
    assert.ok(!/^event:\s*error/m.test(result), id + ' failed');
    return result;
  }
  const count = (asset) =>
    read(
      `select count(*) from mt_${model} where tenant_id=${tenant} and ${prefix}_device='${asset}'`,
    );
  const asset = '投影仪' + Date.now().toString().slice(-6);
  const returned = '打印机' + Date.now().toString().slice(-6);
  async function create(asset, out, id) {
    const page = await open('buyer');
    await send(
      page,
      '帮张三登记借用一台' +
        asset +
        '，借用日期为2026年12月25日，' +
        (out ? '未归还。' : '已经在2026年12月26日归还，归还状态为已归还。'),
      id,
    );
    const approve = page.getByTestId('aurabot-confirm-approve').last();
    await expect(approve).toBeEnabled({ timeout: 8000 });
    const card = page.getByTestId('aurabot-confirm-card').last();
    await expect(card).toContainText(asset);
    await expect(card).not.toContainText(/Execute|loan_[a-f0-9]{8}/);
    assert.equal(count(asset), '0');
    const exec = page.waitForResponse((r) => r.url().endsWith('/aurabot/execute'));
    await approve.click();
    assert.ok(!(await (await exec).text()).includes('event:error'));
    await capture(page, id + '-result');
    assert.equal(count(asset), '1');
    assert.equal(
      read(
        `select count(*) from mt_${model} where tenant_id=${tenant} and ${prefix}_device='${asset}' and ${prefix}_borrower='张三' and ${prefix}_state='${out ? 'out' : 'returned'}' and ${prefix}_borrowed_on::date='2026-12-25' and ${prefix}_returned_on ${out ? 'is null' : "::date='2026-12-26'"}`,
      ),
      '1',
    );
    const link = page.getByTestId('created-record').last();
    await link.waitFor({ timeout: 8000 });
    const popup = page.waitForEvent('popup');
    await link.click();
    const detail = await popup;
    await detail.getByText(asset, { exact: true }).first().waitFor({ timeout: 12000 });
    await capture(detail, id + '-detail');
    await page.reload();
    await page.getByText(asset, { exact: true }).first().waitFor({ timeout: 12000 });
    await capture(page, id + '-list');
  }
  await create(asset, true, 'A3');
  await create(returned, false, 'A4');
  const viewer = await open('viewer');
  const denied = '扫描仪' + Date.now().toString().slice(-6);
  const deniedResult = await send(
    viewer,
    '帮张三登记借用一台' + denied + '，借用日期为2026年12月25日，未归还。',
    'A5',
  );
  assert.ok(
    !deniedResult.includes('confirm_required') &&
      /权限|授权|不可用|无法|不能|没有/.test(deniedResult),
  );
  await expect(viewer.getByTestId('aurabot-confirm-approve')).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: '新建', exact: true })).toHaveCount(0);
  await expect(viewer.getByText('编辑', { exact: true })).toHaveCount(0);
  const forbiddenCreate = await viewer.request.post('/api/dynamic/' + model + '/create', {
    data: {
      [prefix + '_device']: denied,
      [prefix + '_borrower']: '张三',
      [prefix + '_state']: 'out',
      [prefix + '_borrowed_on']: '2026-12-25',
    },
    headers: { Origin: baseURL, Referer: baseURL + '/p/' + model },
  });
  assert.equal(forbiddenCreate.status(), 403);
  assert.equal(count(denied), '0');
  const reader = await open('viewer');
  const results = await send(
    reader,
    '查一下当前应用里还有哪些设备没有归还，列出设备名称、借用人和日期。',
    'A6',
  );
  assert.ok(results.includes(asset) && !results.includes(returned));

  const events = results
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)));
  assert.ok(
    events.some(
      (e) =>
        e.toolName === 'list_' + model &&
        e.input.filters?.some(
          (f) => f.fieldName === prefix + '_state' && f.operator === 'EQ' && f.value === 'out',
        ),
    ),
  );
  await expect(reader.getByTestId('chat-msg-agent').last()).toContainText(asset);
  const owner = await open('buyer');
  const exported = await send(owner, '把当前应用里未归还的设备借用记录导出为 Excel 文件。', 'A7');
  assert.ok(exported.includes('xlsx_model_' + model));
  const confirm = owner.getByTestId('aurabot-confirm-approve').last();
  await expect(confirm).toBeEnabled({ timeout: 8000 });
  const receipt = owner.waitForResponse((r) => r.url().endsWith('/aurabot/execute'));
  await expect(owner.getByTestId('aurabot-confirm-card').last()).toContainText(/归还状态.*未归还/);
  await confirm.click();
  const raw = await (await receipt).text();
  assert.ok(raw.includes('event:result_contract') && !raw.includes('event:error'));

  const link = owner.getByTestId('workbook-download').last();
  await link.waitFor({ timeout: 5000 });
  await capture(owner, 'A7-result');
  const url = await link.getAttribute('href');
  assert.match(url, new RegExp('^/api/dynamic/' + model + '/exports/[0-9A-Z]{26}/download$'));
  const download = owner.waitForEvent('download', { timeout: 15000 });
  await link.click();
  await (await download).saveAs(output + '/records.xlsx');
  const expected = Number(
    read(`select count(*) from mt_${model} where tenant_id=${tenant} and ${prefix}_state='out'`),
  );
  execFileSync('python3', [
    '-c',
    `
import sys,openpyxl
rows=list(openpyxl.load_workbook(sys.argv[1],read_only=True,data_only=True).active.values)
assert len(rows)==int(sys.argv[4])+1, (len(rows),sys.argv[4])
assert set(rows[0])=={'设备名称','借用人','借用日期','归还状态','归还日期'}
assert any(sys.argv[2] in row and '张三' in row for row in rows[1:])
assert all(sys.argv[3] not in row for row in rows[1:])
`,
    output + '/records.xlsx',
    asset,
    returned,
    String(expected),
  ]);
  console.log('Verified Excel rows', expected);
  const other = await viewer.request.get(url, { maxRedirects: 0 });
  assert.ok([400, 403, 404].includes(other.status()));
  assert.equal(other.headers()['content-disposition'], undefined);
  const forbidden = await send(
    await open('viewer'),
    '把当前应用里未归还的设备借用记录导出为 Excel 文件。',
    'A9',
  );
  assert.ok(!/confirm_required|xlsx_model_|\/download/.test(forbidden));
  assert.equal(definitions(), before);
  console.log('No Agent or deployment added', before);
}
async function requestTurn(page, message) {
  const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/chat/stream'), {
    timeout: 90000,
  });
  await page.getByTestId('aurabot-input').fill(message);
  await page.getByTestId('aurabot-send').click();
  const stream = await response;
  const request = stream.request().postDataJSON();
  const body = await stream.text();
  assert.ok(!body.includes('event:error'));
  const events = body
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)));
  return { request, events, decision: events.find((e) => e.pendingTurnId) };
}
async function openDefault(page, model) {
  await page.goto('/p/' + model);
  await page.getByTestId('ai-panel-toggle').click();
  await expect(page.getByTestId('agent-selector-trigger')).toContainText('AuraBot');
}
async function decide(page, turn, confirm) {
  const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/execute'));
  await page
    .getByTestId(confirm ? 'aurabot-confirm-approve' : 'aurabot-confirm-cancel')
    .last()
    .click();
  const exec = await response;
  assert.equal(exec.request().postDataJSON().pendingTurnId, turn.decision.pendingTurnId);
  assert.equal(exec.request().postDataJSON().confirmed, confirm);
  assert.ok(!(await exec.text()).includes('event:error'));
}
async function windows() {
  const model = config.loanModel;
  assert.match(model, /^loan_[a-f0-9]{8}_record$/);
  for (let i = 1; i <= 3; i++) {
    const buy = await login('buyer');
    const spreadsheet = i === 1 ? await login('buyer') : await buy.context().newPage();
    await buy.goto('/p/inv_inventory');
    await buy.getByText('直线导轨', { exact: true }).first().waitFor();
    await buy.getByTestId('ai-panel-toggle').click();
    await buy.getByTestId('agent-selector-trigger').click();
    await buy
      .getByTestId('agent-selector-dropdown')
      .getByText('采购申请助理', { exact: true })
      .click();
    await openDefault(spreadsheet, model);
    const title = '多窗备料' + Date.now().toString().slice(-8);
    const count = () =>
      read(
        `select count(*) from mt_supply_request_draft where tenant_id=${tenant} and srd_title='${title}'`,
      );
    const [order, book] = await Promise.all([
      requestTurn(
        buy,
        `装配一仓需要直线导轨共60个，请核对可用库存，仅按缺口创建一份采购申请草稿，主题为「${title}」，建议供应商为云川机电。不要下单。`,
      ),
      requestTurn(spreadsheet, '把当前应用里未归还的设备借用记录导出为 Excel 文件。'),
    ]);
    assert.ok(order.decision && book.decision);
    assert.notEqual(order.request.conversationId, book.request.conversationId);
    assert.notEqual(order.decision.pendingTurnId, book.decision.pendingTurnId);
    assert.equal(book.decision.toolName, 'xlsx_model_' + model);
    const card = buy.getByTestId('aurabot-confirm-card').last();
    await expect(card).toContainText(title);
    await expect(card).toContainText('23');
    await expect(spreadsheet.getByTestId('aurabot-confirm-card').last()).toContainText('未归还');
    await decide(spreadsheet, book, true);
    await expect(spreadsheet.getByTestId('workbook-download').last()).toBeVisible();
    await expect(card).toContainText(title);
    await capture(buy, 'W' + i + '-pending');
    assert.equal(count(), '0');
    await decide(buy, order, i === 3);
    assert.equal(count(), i === 3 ? '1' : '0');
    if (i === 3) await expect(buy.getByTestId('created-record').last()).toBeVisible();
    await capture(buy, 'W' + i + '-resolved');
    for (const c of browser.contexts()) await c.close();
  }
}

// Fixed before generating any apps. Keep unsuccessful generations in the denominator.
const cases = [
  ['报修工单', '设备名称', 'device', '空压机', '报修人', 'reporter', '陈雨'],
  ['访客预约', '访客单位', 'company', '海星科技', '来访日期', 'visit_on', '2026-12-29'],
  ['物料领用', '物料名称', 'item', '钢板', '领用数量', 'quantity', 12],
  ['图书入库', '书名', 'book', '管理学', '作者', 'author', '李明'],
  ['培训报名', '课程名称', 'course', '项目管理', '学员姓名', 'student', '赵宁'],
];
async function sample() {
  const results = [];
  const definitions = () =>
    read(
      `select (select count(*) from ab_agent_definition where tenant_id=${tenant})||'/'||(select count(*) from ab_agent_deployment where tenant_id=${tenant})`,
    );
  const before = definitions();
  for (const [app, label, key, example, other, field, value] of cases) {
    const prefix = 'eval_' + crypto.randomUUID().slice(0, 8),
      model = prefix + '_record';
    const test = { app, model, published: false, created: false, queried: false, blocked: false };
    results.push(test);
    const item = example + Date.now().toString().slice(-6);
    const count = () => read(`select count(*) from mt_${model} where tenant_id=${tenant}`);
    try {
      const admin = await login('admin');
      await admin.goto('/meta/ai-modeling');
      const type = typeof value === 'number' ? '整数' : field.endsWith('_on') ? '日期' : '字符串';
      await admin
        .locator('textarea')
        .first()
        .fill(
          `建立${app}应用，插件编码 ${prefix}，只创建一个模型 ${model}。只需两个必填字段：${label}（字符串，编码 ${prefix}_${key}）、${other}（${type}，编码 ${prefix}_${field}）。生成增删改命令、权限和列表、新建、编辑、详情页。界面使用中文。`,
        );
      const generated = admin.waitForResponse((r) => r.url().endsWith('/nl-modeling/generate'), {
        timeout: 150000,
      });
      await admin
        .getByRole('button', { name: /AI\s*生成/ })
        .first()
        .click();
      const spec = await (await generated).json();
      assert.equal(spec.pluginCode, prefix);
      assert.deepEqual(
        spec.resources.models.map((m) => m.code),
        [model],
      );
      assert.deepEqual(
        spec.resources.fields.map((f) => f.code).sort(),
        [prefix + '_' + key, prefix + '_' + field].sort(),
      );
      assert.ok(
        spec.resources.commands.every(
          (c) =>
            c.code.startsWith(prefix + ':') &&
            c.modelCode === model &&
            ['create', 'update', 'delete'].includes(c.type.toLowerCase()),
        ),
      );
      assert.equal(read(`select count(*) from ab_meta_model where code='${model}'`), '0');
      await admin.getByRole('button', { name: '部署为插件' }).click();
      await admin
        .locator('a[href="/p/' + model + '"]')
        .first()
        .click({ timeout: 30000 });
      assert.equal(count(), '0');
      test.published = true;
      await grantLoanPermissions(admin, model);
      const user = await login('buyer');
      await openDefault(user, model);
      const prompt = `请新建一条记录，${label}为「${item}」，${other}为${value}。`;
      const turn = await requestTurn(user, prompt);
      assert.equal(turn.request.pageContext.modelCode, model);
      assert.ok(!turn.request.agentCode || turn.request.agentCode === 'aurabot');
      assert.ok(turn.decision?.toolName.includes(model));
      const card = user.getByTestId('aurabot-confirm-card').last();
      await expect(card).toContainText(item);
      await expect(card).toContainText(String(value));
      assert.equal(count(), '0');
      await decide(user, turn, true);
      assert.equal(count(), '1');
      assert.equal(
        read(
          `select count(*) from mt_${model} where tenant_id=${tenant} and ${prefix}_${key}='${item}' and ${prefix}_${field}='${value}'`,
        ),
        '1',
      );
      const popup = user.waitForEvent('popup');
      await user.getByTestId('created-record').last().click({ timeout: 10000 });
      const detail = await popup;
      await detail.getByText(item, { exact: true }).first().waitFor({ timeout: 12000 });
      await capture(detail, prefix + '-detail');
      test.created = true;
      const viewer = await login('viewer');
      await openDefault(viewer, model);
      const query = await requestTurn(
        viewer,
        '请列出当前应用的所有记录，包括' + label + '和' + other + '。',
      );
      assert.ok(query.events.some((e) => e.toolName === 'list_' + model));
      await expect(viewer.getByTestId('chat-msg-agent').last()).toContainText(item);
      await expect(viewer.locator('body')).not.toContainText('common.button.');
      await capture(viewer, prefix + '-list');
      test.queried = true;
      const denied = await requestTurn(viewer, prompt.replace(item, item + '副本'));
      assert.ok(!denied.decision);
      assert.equal(count(), '1');
      await expect(viewer.getByRole('button', { name: '新建', exact: true })).toHaveCount(0);
      test.blocked = true;
    } catch (err) {
      test.error = String(err.message).split('\n')[0].slice(0, 130);
      await capture(browser.contexts().at(-1).pages().at(-1), prefix + '-failed');
    } finally {
      console.log(JSON.stringify(test));
      writeFileSync(output + '/sample.json', JSON.stringify(results, null, 2));
      for (const c of browser.contexts()) await c.close();
    }
  }
  assert.equal(definitions(), before);
  const passed = results.filter((r) => r.blocked).length;
  console.log('Full sample', passed, '/', results.length);
  assert.equal(passed, cases.length);
}

async function exports() {
  const model = config.loanModel;
  assert.match(model, /^loan_[a-f0-9]{8}_record$/);
  const prefix = model.slice(0, -7);
  async function workbook(page, prompt, id, expected) {
    const turn = await requestTurn(page, prompt);
    assert.ok(turn.decision, 'No workbook confirmation for ' + id);
    const card = page.getByTestId('aurabot-confirm-card').last();
    for (const item of expected) await expect(card).toContainText(item);
    await capture(page, id + '-confirm');
    await decide(page, turn, true);
    const link = page.getByTestId('workbook-download').last();
    await expect(link).toBeVisible({ timeout: 10000 });
    await capture(page, id + '-download');
    const url = await link.getAttribute('href');
    const download = page.waitForEvent('download');
    await link.click();
    const file = output + '/' + id + '.xlsx';
    await (await download).saveAs(file);
    const rows = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          'import sys,openpyxl,json;print(json.dumps(list(openpyxl.load_workbook(sys.argv[1],read_only=True,data_only=True).active.values),default=str))',
          file,
        ],
        { encoding: 'utf8' },
      ),
    );
    return { rows, url };
  }
  const existing = read(
    `select ${prefix}_device from mt_${model} where tenant_id=${tenant} and ${prefix}_state='out' and ${prefix}_borrower='张三' and ${prefix}_borrowed_on::date='2026-12-25' order by 1`,
  ).split('\n');
  assert.ok(existing[0]);
  for (const [name, day] of [
    ['李四', '25'],
    ['张三', '24'],
    ['张三', '26'],
  ]) {
    const page = await login('buyer');
    await openDefault(page, model);
    const device = '测试仪' + Date.now().toString().slice(-7);
    const turn = await requestTurn(
      page,
      `帮${name}登记借用一台${device}，借用日期为2026年12月${day}日，未归还。`,
    );
    await expect(page.getByTestId('aurabot-confirm-card').last()).toContainText(device);
    await decide(page, turn, true);
    assert.equal(
      read(
        `select count(*) from mt_${model} where tenant_id=${tenant} and ${prefix}_device='${device}' and ${prefix}_state='out' and ${prefix}_borrower='${name}' and ${prefix}_borrowed_on::date='2026-12-${day}'`,
      ),
      '1',
    );
    await page.context().close();
  }
  const buyer = await login('buyer');
  await openDefault(buyer, model);
  const result = await workbook(
    buyer,
    '请把当前应用中未归还、借用人是张三且借用日期从2026-12-25起至2026-12-26之前（不含26日）的借用记录导出为 Excel。',
    'combined',
    ['未归还', '张三', '2026-12-25', '2026-12-26'],
  );
  assert.deepEqual(
    result.rows
      .slice(1)
      .map((r) => r[result.rows[0].indexOf('设备名称')])
      .sort(),
    existing,
  );
  await buyer.context().close();
  const page = await login('inventory');
  await openDefault(page, 'inv_inventory');
  const prompt = '请导出跨对象报表《各仓库库存金额》为 Excel。';
  const report = await workbook(page, prompt, 'joined', ['各仓库库存金额']);
  const truth = read(
    `select w.inv_warehouse_name,coalesce(sum(b.inv_bal_amount::numeric),0),count(b.pid) from mt_inv_warehouse w left join mt_inv_balance b on w.pid=b.inv_bal_warehouse_id and b.tenant_id=${tenant} where w.tenant_id=${tenant} and w.inv_warehouse_status='enabled' group by w.inv_warehouse_name order by 1`,
  )
    .split('\n')
    .map((r) => r.split('|'));
  assert.ok(truth.length && truth.some((r) => Number(r[2]) > 0));
  assert.equal(report.rows.length, truth.length + 1);
  for (const [warehouse, amount, qty] of truth) {
    const row = report.rows.slice(1).find((r) => r.includes(warehouse));
    assert.ok(row && row.length === 3);
    assert.deepEqual(
      row
        .filter((v) => v !== warehouse)
        .map(Number)
        .sort(),
      [Number(amount), Number(qty)].sort(),
    );
  }
  const viewer = await login('viewer');
  await openDefault(viewer, model);
  const denied = await requestTurn(viewer, prompt);
  assert.ok(!denied.decision);
  const download = await viewer.request.get(report.url, { maxRedirects: 0 });
  assert.ok([400, 403, 404].includes(download.status()));
  console.log('Verified filtered and joined workbooks and unauthorized access');
}

async function census() {
  // This measures structural prerequisites for the list -> create -> detail demo only.
  // It does not infer user permissions, tool correctness or successful live execution.
  const snapshot = JSON.parse(
    read(`with models as (
 select distinct m.plugin_pid,m.code from ab_meta_model m where m.tenant_id=${tenant}
 and m.is_current and not m.deleted_flag and m.status='published'
 ), pages as (
 select model_code,bool_or(kind='list') as listing,bool_or(kind='detail') as detail
 from ab_page_schema where tenant_id=${tenant} and is_current and not deleted_flag and status='published' group by model_code
 ), commands as (
 select distinct model_code from ab_command_definition where tenant_id=${tenant}
 and is_current and not deleted_flag and status='published' and lower(execution_config->>'type')='create'
 ), coverage as (
 select m.plugin_pid, m.code, coalesce(listing,false) as listing, coalesce(detail,false) as detail,
 (c.model_code is not null) as creation,
 coalesce(listing and detail and c.model_code is not null,false) as ready
 from models m left join pages p on p.model_code=m.code left join commands c on c.model_code=m.code
 ), plugins as (
 select plugin_pid,bool_and(ready) as complete,bool_or(ready) as partial from coverage
 where plugin_pid is not null group by plugin_pid
 )
 select json_build_object('models',count(*),'missingList',count(*) filter(where not listing),
 'missingDetail',count(*) filter(where not detail),'missingCreate',count(*) filter(where not creation),
 'readyModels',count(*) filter(where ready),'unassigned',count(*) filter(where plugin_pid is null),
 'plugins',(select count(*) from plugins),'allModelsReady',(select count(*) from plugins where complete),
 'someModelsReady',(select count(*) from plugins where partial),'gaps',coalesce(json_agg(json_build_object(
 'model',code,'list',listing,'detail',detail,'create',creation) order by code) filter(where not ready),'[]'::json))
 from coverage`),
  );
  assert.ok(snapshot.models > 0 && snapshot.gaps.length + snapshot.readyModels === snapshot.models);
  writeFileSync(output + '/census.json', JSON.stringify(snapshot, null, 2));
  const { gaps, ...summary } = snapshot;
  console.log('Published model metadata', summary);
}

const originHeaders = { Origin: baseURL, Referer: baseURL + '/' };
const draftCount = (title) => {
  assert.match(title, /^复核[0-9]+$/);
  return Number(
    read(
      `select count(*) from mt_supply_request_draft where tenant_id=${tenant} and srd_title='${title}'`,
    ),
  );
};
async function proposal(title) {
  const page = await login('buyer');
  await page.goto('/p/inv_inventory');
  await page.getByText('直线导轨', { exact: true }).first().waitFor();
  await page.getByTestId('ai-panel-toggle').click();
  await page.getByTestId('agent-selector-trigger').click();
  await page
    .getByTestId('agent-selector-dropdown')
    .getByText('采购申请助理', { exact: true })
    .click();
  const turn = await requestTurn(
    page,
    `装配一仓直线导轨需求总量为60个。请核对库存，按缺口创建一份采购申请草稿，申请主题为「${title}」，建议供应商为云川机电。不要下单。`,
  );
  assert.ok(turn.decision);
  assert.equal(Number(turn.decision.input.srd_demand), 60);
  assert.equal(Number(turn.decision.input.srd_qty), 23);
  await expect(page.getByTestId('aurabot-confirm-card').last()).toContainText(title);
  assert.equal(draftCount(title), 0);
  return { page, turn };
}
async function executeDecision(page, yes = true) {
  const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/execute'));
  await page
    .getByTestId(yes ? 'aurabot-confirm-approve' : 'aurabot-confirm-cancel')
    .last()
    .click();
  const result = await response;
  const body = await result.text();
  return {
    request: result.request().postDataJSON(),
    body,
    events: body
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6))),
  };
}
async function openReceipt(page, title) {
  const popup = page.waitForEvent('popup');
  await page.getByTestId('created-record').last().click({ timeout: 18000 });
  const detail = await popup;
  await detail.getByText(title, { exact: true }).first().waitFor({ timeout: 14000 });
  return detail;
}
async function changeStock(admin, from, to) {
  const row = read(
    `select pid,inv_bal_available_qty,inv_bal_qty,row_version from mt_inv_balance where tenant_id=${tenant} and inv_bal_product_name='直线导轨'`,
  ).split('|');
  assert.equal(row.length, 4);
  assert.equal(Number(row[1]), from);
  assert.equal(Number(row[2]), from);
  const res = await admin.request.put('/api/dynamic/inv_balance/' + row[0], {
    headers: { ...originHeaders, 'X-Base-Record-Version': row[3] },
    data: { inv_bal_qty: to, inv_bal_available_qty: to },
  });
  const result = await res.json();
  assert.equal(result.code, '0', result.message);
  assert.equal(
    Number(
      read(
        `select inv_bal_available_qty from mt_inv_balance where tenant_id=${tenant} and pid='${row[0]}'`,
      ),
    ),
    to,
  );
}
async function recheck() {
  const title = '复核' + Date.now();
  const admin = await login('admin');
  const first = await proposal(title);
  await suspended(first.page, first.turn, title);
  await capture(first.page, 'S6-original');
  await changeStock(admin, 37, 52);
  try {
    const changed = await executeDecision(first.page);
    const revised = changed.events.find((e) => e.pendingTurnId);
    assert.ok(revised);
    assert.notEqual(revised.pendingTurnId, first.turn.decision.pendingTurnId);
    assert.equal(Number(revised.input.srd_qty), 8);
    assert.equal(draftCount(title), 0);
    const card = first.page.getByTestId('aurabot-confirm-card').last();
    await expect(card).toContainText('37 → 52');
    await expect(card).toContainText('23 → 8');
    await expect(card.getByTestId('aurabot-confirm-approve')).toBeEnabled();
    // Also restore the revised card from the service, not the original quantity.
    await first.page.reload();
    if (!(await first.page.getByTestId('aurabot-panel').isVisible()))
      await first.page.getByTestId('ai-panel-toggle').click();
    await suspended(first.page, { ...first.turn, decision: revised }, title);
    await expect(card).toContainText('23 → 8');
    await card.scrollIntoViewIfNeeded();
    await capture(first.page, 'S6-change');
    const stale = await first.page.request.post('/api/ai/aurabot/execute', {
      headers: originHeaders,
      data: changed.request,
    });
    assert.match(await stale.text(), /event:error/);
    assert.equal(draftCount(title), 0);
    const accepted = await executeDecision(first.page);
    assert.equal(accepted.request.pendingTurnId, revised.pendingTurnId);
    assert.equal(draftCount(title), 1);
    assert.equal(
      read(
        `select srd_qty,srd_demand,srd_state from mt_supply_request_draft where tenant_id=${tenant} and srd_title='${title}'`,
      ),
      '8|60|草稿',
    );
    const detail = await openReceipt(first.page, title);
    await capture(detail, 'S6-draft');
  } finally {
    await changeStock(admin, 52, 37);
  }
}

async function revisit(page, id) {
  await page.goto('/p/inv_inventory');
  await page.getByText('直线导轨', { exact: true }).first().waitFor();
  if (!(await page.getByTestId('aurabot-panel').isVisible()))
    await page.getByTestId('ai-panel-toggle').click();
  await page.getByTestId('aurabot-history-trigger').click();
  await page.getByTestId('aurabot-session-' + id).click({ timeout: 14000 });
}
async function suspended(page, turn, title) {
  const id = turn.request.conversationId;
  const res = await page.request.get('/api/ai/aurabot/conversations/' + id + '/execution');
  const body = await res.json();
  assert.equal(body.data?.decision?.pendingTurnId, turn.decision.pendingTurnId);
  assert.deepEqual(Object.keys(body.data.decision).sort(), [
    'createdAt',
    'input',
    'pendingTurnId',
    'status',
    'toolId',
    'toolName',
  ]);
  const card = page.getByTestId('aurabot-confirm-card');
  await expect(card).toHaveCount(1, { timeout: 12000 });
  await expect(card).toContainText(title, { timeout: 30000 });
  await expect(card.getByTestId('aurabot-confirm-approve')).toBeEnabled({ timeout: 12000 });
  assert.equal(draftCount(title), 0);
}
async function waitForRestart(viewer) {
  const pid = () =>
    execFileSync('lsof', ['-nP', '-tiTCP:' + config.javaPort, '-sTCP:LISTEN'], {
      encoding: 'utf8',
    }).trim();
  assert.match(String(config.javaPort), /^64\d\d$/);
  const before = pid();
  assert.match(before, /^\d+$/);
  console.log('Ready for controlled Java restart', before);
  await expect
    .poll(
      async () => {
        try {
          const after = pid();
          if (!/^\d+$/.test(after) || after === before) return false;
          const result = await viewer.request.get('/api/ai/aurabot/conversations', {
            timeout: 3000,
          });
          return result.ok() && (await result.json()).code === '0';
        } catch {
          return false;
        }
      },
      { timeout: 150000, intervals: [1000] },
    )
    .toBe(true);
  console.log('Java restarted', before, pid());
}

async function resume() {
  const title = '复核' + Date.now();
  const { page, turn } = await proposal(title);
  const id = turn.request.conversationId;
  await suspended(page, turn, title);
  await page.reload();
  if (!(await page.getByTestId('aurabot-panel').isVisible()))
    await page.getByTestId('ai-panel-toggle').click();
  await suspended(page, turn, title);
  await capture(page, 'S9-refresh');
  const viewer = await login('viewer');
  const readOther = await viewer.request.get('/api/ai/aurabot/conversations/' + id + '/execution');
  assert.ok(!(await readOther.text()).includes(turn.decision.pendingTurnId));
  const data = {
    pendingTurnId: turn.decision.pendingTurnId,
    toolId: turn.decision.toolId,
    confirmed: true,
  };
  const other = await viewer.request.post('/api/ai/aurabot/execute', {
    headers: originHeaders,
    data,
  });
  assert.match(await other.text(), /event:error/);
  await suspended(page, turn, title);
  await page.context().close();
  await waitForRestart(viewer);
  const fresh = await login('buyer');
  await revisit(fresh, id);
  await suspended(fresh, turn, title);
  await capture(fresh, 'S9-relogin');
  // Close the client as soon as the command commits, before the continuation body is consumed.
  const request = fresh.waitForRequest((r) => r.url().endsWith('/aurabot/execute'));
  await fresh.getByTestId('aurabot-confirm-approve').click();
  assert.equal((await request).postDataJSON().pendingTurnId, data.pendingTurnId);
  await expect.poll(() => draftCount(title), { timeout: 18000, intervals: [80, 100] }).toBe(1);
  await fresh.context().close();
  const recovered = await login('buyer');
  await revisit(recovered, id);
  const detail = await openReceipt(recovered, title);
  const proof = await (
    await recovered.request.get('/api/ai/aurabot/conversations/' + id + '/execution')
  ).json();
  assert.equal(proof.data.decision?.status, 'created');
  assert.equal(proof.data.decision.data.recordPid, detail.url().split('/').at(-1));
  assert.equal(await recovered.getByTestId('created-record').count(), 1);
  await expect(recovered.getByTestId('aurabot-panel')).not.toContainText(
    /LLM request failed|Connection reset/,
  );
  await capture(recovered, 'S9-receipt');
  await capture(detail, 'S9-detail');
  await expect(recovered.getByTestId('aurabot-confirm-card')).toHaveCount(0);
  const replay = await recovered.request.post('/api/ai/aurabot/execute', {
    headers: originHeaders,
    data,
  });
  assert.match(await replay.text(), /event:error/);
  assert.equal(draftCount(title), 1);
  assert.equal(
    read(
      `select srd_qty,srd_state from mt_supply_request_draft where tenant_id=${tenant} and srd_title='${title}'`,
    ),
    '23|草稿',
  );
  assert.equal(
    read(
      `select count(*) from ab_idempotency_record i join mt_supply_request_draft d on i.outcome->'result'->'data'->>'recordPid'=d.pid and i.tenant_id=d.tenant_id where d.tenant_id=${tenant} and d.srd_title='${title}' and i.status='SUCCEEDED' and i.command_code like 'agent.pending_tool_execution:%'`,
    ),
    '1',
  );
}
async function revoke() {
  const title = '复核' + Date.now();
  const admin = await login('admin');
  const { page, turn } = await proposal(title);
  await suspended(page, turn, title);
  const role = read(`select pid from ab_role where tenant_id=${tenant} and code='showcase_buyer'`);
  const permission = read(
    `select pid from ab_permission where tenant_id=${tenant} and code='model.supply_request_draft.create'`,
  );
  const url = '/api/roles/' + role + '/permissions';
  const ids = async () => (await (await admin.request.get(url)).json()).data;
  const before = await ids();
  assert.ok(before.includes(permission));
  const save = async (data) =>
    assert.equal(
      (await (await admin.request.post(url, { data, headers: originHeaders })).json()).code,
      '0',
    );
  try {
    await save(before.filter((p) => p !== permission));
    assert.ok(!(await ids()).includes(permission));
    const attempted = await executeDecision(page);
    assert.match(attempted.body, /event:error/);
    await expect(page.getByTestId('created-record')).toHaveCount(0);
    assert.equal(draftCount(title), 0);
    await expect(page.getByTestId('aurabot-panel')).toContainText('未获授权');
    await capture(page, 'S9-denied');
  } finally {
    const current = await ids();
    if (!current.includes(permission)) await save([...current, permission]);
    assert.ok((await ids()).includes(permission));
  }
}
async function competing() {
  const title = '复核' + Date.now();
  const [a, b] = await Promise.all([proposal(title), proposal(title)]);
  assert.notEqual(a.turn.decision.pendingTurnId, b.turn.decision.pendingTurnId);
  const responses = await Promise.all([executeDecision(a.page), executeDecision(b.page)]);
  assert.equal(draftCount(title), 1);
  const pages = [a.page, b.page];
  await expect
    .poll(
      async () =>
        (await Promise.all(pages.map((p) => p.getByTestId('created-record').count()))).reduce(
          (x, y) => x + y,
        ),
      { timeout: 8000 },
    )
    .toBe(1);
  for (const [i, p] of pages.entries()) {
    const created = await p.getByTestId('created-record').count();
    if (!created) {
      assert.match(responses[i].body, /event:error|"success":false/);
      await expect(p.getByTestId('aurabot-panel')).toContainText('已有相同业务申请');
    }
    await capture(p, created ? 'S6-winner' : 'S6-blocked');
  }
}

async function sufficient() {
  const title = '复核' + Date.now();
  const admin = await login('admin');
  const { page, turn } = await proposal(title);
  await suspended(page, turn, title);
  await changeStock(admin, 37, 60);
  try {
    await page.reload();
    if (!(await page.getByTestId('aurabot-panel').isVisible()))
      await page.getByTestId('ai-panel-toggle').click();
    await suspended(page, turn, title);
    const outcome = await executeDecision(page);
    assert.ok(!outcome.events.some((e) => e.pendingTurnId));
    await expect(page.getByTestId('aurabot-panel')).toContainText('无需补货');
    await expect(page.getByTestId('created-record')).toHaveCount(0);
    assert.equal(draftCount(title), 0);
    await capture(page, 'S6-sufficient');
  } finally {
    await changeStock(admin, 60, 37);
  }
}

const scenarios = {
  ...sets({ waitForRestart, config, tenant, output, login, read, capture, requestTurn, originHeaders }),
  ...insights({
    config,
    tenant,
    output,
    account,
    login,
    read,
    capture,
    openDefault,
    requestTurn,
    originHeaders,
  }),
  ...awareness({
    config,
    tenant,
    baseURL,
    output,
    lead,
    login,
    read,
    capture,
    openDefault,
    requestTurn,
    decide,
    openReceipt,
    originHeaders,
  }),
  sufficient,
  restartReview: govern,
  resume,
  revoke,
  competing,
  recheck,
  census,
  exports,
  sample,
  windows,
  native,
  sales,
  inventory,
  modeling,
  register,
  buyer,
  govern,
  viewer,
};
const command = process.argv[3] || 'all';
try {
  const order =
    command === 'all' ? ['sales', 'inventory', 'buyer', 'register', 'viewer', 'govern'] : [command];
  for (const name of order) {
    assert.ok(Object.hasOwn(scenarios, name));
    await scenarios[name]();
    completed.push(name);
    writeFileSync(output + '/passed.json', JSON.stringify(completed));
    for (const context of browser.contexts()) await context.close();
  }
} catch (e) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (page) await capture(page, 'failure');
  throw e;
} finally {
  await browser.close();
}
