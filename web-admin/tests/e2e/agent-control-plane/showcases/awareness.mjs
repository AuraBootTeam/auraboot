import { expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export function awareness({
  config,
  tenant,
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
}) {
  async function publishRepair() {
    const page = await login('admin');
    const prefix = 'fix_' + crypto.randomUUID().slice(0, 6);
    await page.goto('/meta/ai-modeling');
    await page
      .locator('textarea')
      .first()
      .fill(
        `建立设备维修应用，插件编码 ${prefix}。生成以下五个模型。下列每个模型和字段编码都加前缀 ${prefix}_。设备档案 asset 有设备名称 asset_name。维修工单 job 有工单主题 subject、所属设备 asset_id 引用 asset、维修状态 stage（静态字典，维修中 working、已修复 fixed、已复检 checked）。备件档案 part 有备件名称 part_name。耗材明细 usage 有明细名称 usage_name、所属工单 job_id 引用 job、使用备件 part_id 引用 part、数量 qty 正整数。复检记录 review 有复检主题 review_name、复检工单 review_job_id 引用 job。每个模型第一字段是标题，均必填。引用字段用 reference 类型，refTarget.targetEntity 填完整模型编码，valueField 为 pid，displayField 填目标标题字段。明确输出每个模型的字段绑定 bindings、增删改命令和权限。不要生成页面和菜单，平台按绑定自动补全。中文界面。`,
      );
    const generate = page.waitForResponse((r) => r.url().endsWith('/nl-modeling/generate'), {
      timeout: 180000,
    });
    await page
      .getByRole('button', { name: /AI\s*生成/ })
      .first()
      .click();
    const spec = await (await generate).json();
    writeFileSync(output + '/repair.json', JSON.stringify(spec));
    console.log(
      prefix,
      spec.resources?.models?.map((m) => m.code),
    );
    assert.equal(spec.pluginCode, prefix);
    await capture(page, 'S10-preview');
    const apply = page.waitForResponse((r) => r.url().endsWith('/nl-modeling/apply'), {
      timeout: 60000,
    });
    await page.getByRole('button', { name: '部署为插件' }).click();
    const response = await apply;
    assert.equal(response.status(), 200);
    const result = await response.json();
    assert.equal(result.code, '0', result.message);
    await page
      .locator('a[href="/p/' + prefix + '_job"]')
      .first()
      .waitFor({ timeout: 15000 });
    await capture(page, 'S10-published');
    await page.context().close();
    return prefix;
  }
  async function repairRoles(prefix) {
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    const admin = await login('admin');
    for (const [role, actions] of [
      ['showcase_buyer', ['read', 'create']],
      ['crm_viewer', ['read']],
    ]) {
      const roleId = read(`select pid from ab_role where tenant_id=${tenant} and code='${role}'`);
      assert.match(roleId, /^[0-9A-Z]{26}$/);
      const url = '/api/roles/' + roleId + '/permissions';
      const ids = (await (await admin.request.get(url)).json()).data;
      assert.ok(ids.length);
      const add = [];
      for (const model of ['asset', 'job', 'review', 'usage', 'part']) {
        if (role === 'crm_viewer' && model === 'part') continue;
        for (const op of actions) {
          const id = read(
            `select pid from ab_permission where tenant_id=${tenant} and code='model.${prefix}_${model}.${op}'`,
          );
          assert.match(id, /^[0-9A-Z]{26}$/);
          if (!ids.includes(id)) add.push(id);
        }
      }
      if (add.length) {
        const res = await admin.request.post(url, {
          data: [...ids, ...add],
          headers: originHeaders,
        });
        assert.equal((await res.json()).code, '0');
      }
    }
    await admin.context().close();
  }
  async function explainPage(role, model, id, pid, question) {
    const page = await login(role);
    await page.goto('/p/' + model + (pid ? '/view/' + pid : ''));
    await page.getByTestId('ai-panel-toggle').click();
    await expect(page.getByTestId('agent-selector-trigger')).toContainText('AuraBot');
    const response = page.waitForResponse((r) => r.url().endsWith('/aurabot/chat/stream'), {
      timeout: 90000,
    });
    if (question) {
      await page.getByTestId('aurabot-input').fill(question);
      await page.getByTestId('aurabot-send').click();
    } else {
      await page.getByRole('button', { name: /了解本页/ }).click({ timeout: 12000 });
    }
    const stream = await response;
    const request = stream.request().postDataJSON();
    assert.equal(request.pageContext.modelCode, model);
    if (pid) assert.equal(request.pageContext.recordPid, pid);
    assert.ok(!request.agentCode || request.agentCode === 'aurabot');
    const body = await stream.text();
    assert.doesNotMatch(body, /event:\s*(error|confirm_required|tool_start)/);
    const events = body
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)));
    const done = events.find((e) => e.traceId);
    assert.match(done.traceId, /^[a-f0-9-]{36}$/);
    const answer = done.content;
    console.log(id, answer?.slice(0, 330));
    assert.ok(answer?.length > 20);
    await expect(page.getByTestId('aurabot-panel')).toContainText(answer.match(/[一-龥]{2,}/)[0]);
    await expect(page.getByTestId('aurabot-panel')).not.toContainText('正在核对会话运行状态');
    await capture(page, id);
    const trace = done.traceId;
    const facts = read(
      `select output::jsonb->>'system_prompt' from ab_ai_trace_span where trace_id='${trace}' and name='render_prompt' and tenant_id=${tenant}`,
    )
      .split('\n')
      .find((line) => line.startsWith('{"object":'));
    const proof = read(
      `select json_build_object('model',model,'input',input_tokens,'output',output_tokens,'ms',duration_ms,'cost',cost) from ab_ai_trace_span where trace_id='${trace}' and tenant_id=${tenant} and name='llm_round_0' and status='success'`,
    );
    assert.ok(facts);
    const guide = JSON.parse(facts);
    const usage = JSON.parse(proof);
    assert.ok(usage.input > 0 && usage.output > 0 && usage.model);
    writeFileSync(output + '/' + id + '.json', JSON.stringify({ guide, usage, answer }, null, 2));
    await page.context().close();
    return { guide, answer };
  }
  async function registerRepair(prefix) {
    const name = '精密泵' + Date.now().toString().slice(-7);
    const subject = '更换密封圈' + Date.now().toString().slice(-7);
    const page = await login('buyer');
    await openDefault(page, prefix + '_asset');
    const asset = await requestTurn(page, '请新增一条设备档案，设备名称为「' + name + '」。');
    assert.ok(asset.decision);
    assert.equal(asset.decision.input[prefix + '_asset_name'], name);
    await capture(page, 'S10-create');
    await decide(page, asset, true);
    const id = read(
      `select pid from mt_${prefix}_asset where tenant_id=${tenant} and ${prefix}_asset_name='${name}'`,
    );
    assert.match(id, /^[A-Z0-9]{26}$/);
    const detail = await openReceipt(page, name);
    await capture(detail, 'S10-asset');
    await page.context().close();
    const buyer = await login('buyer');
    await openDefault(buyer, prefix + '_job');
    const job = await requestTurn(
      buyer,
      '请为设备「' +
        name +
        '」新建一张维修工单，工单主题「' +
        subject +
        '」，维修状态选维修中。按设备名称解析关联。',
    );
    console.log('job', job.decision?.input, job.events.at(-1)?.content?.slice(0, 160));
    assert.ok(job.decision);
    assert.equal(job.decision.input[prefix + '_asset_id'], id);
    assert.equal(job.decision.input[prefix + '_subject'], subject);
    assert.equal(job.decision.input[prefix + '_stage'], 'working');
    await expect(buyer.getByTestId('aurabot-confirm-card').last()).toContainText(name);
    await capture(buyer, 'S10-confirm-job');
    await decide(buyer, job, true);
    const saved = await openReceipt(buyer, subject);
    await expect(saved.getByText(name, { exact: true }).first()).toBeVisible();
    await capture(saved, 'S10-job-detail');
    assert.equal(
      read(
        `select ${prefix}_asset_id,${prefix}_stage from mt_${prefix}_job where tenant_id=${tenant} and ${prefix}_subject='${subject}'`,
      ),
      id + '|working',
    );
    await buyer.context().close();
    const jobPid = read(
      `select pid from mt_${prefix}_job where tenant_id=${tenant} and ${prefix}_subject='${subject}'`,
    );
    assert.match(jobPid, /^[0-9A-Z]{26}$/);
    return jobPid;
  }
  async function salesGuide() {
    const account = await explainPage('sales', 'crm_account_common', 'S7-account');
    for (const [kind, label] of [
      ['contact', '联系人'],
      ['opportunity', '商机'],
    ]) {
      assert.ok(
        account.guide.references.some(
          (r) => r.source === 'crm_' + kind + '_common' && r.target === 'crm_account_common',
        ),
      );
      assert.ok(account.answer.includes(label));
    }
    assert.ok(account.guide.actions.some((a) => a.operation === 'create'));
    assert.match(account.answer, /(新建|创建|新增)客户/);
    const current = await explainPage('sales', 'crm_lead_common', 'S7-converted', lead);
    for (const kind of ['contact', 'account', 'opportunity']) {
      assert.ok(
        current.guide.references.some(
          (r) =>
            r.field === 'crm_lead_converted_' + kind + '_id' &&
            r.target === 'crm_' + kind + '_common',
        ),
      );
    }
    assert.ok(
      current.guide.actions.some((a) => a.label === '转化线索' && a.availability === 'blocked'),
    );
    assert.match(current.answer, /转化线索|转为客户/);
    assert.match(current.answer, /不可|不允许|受限|无法|不能|禁止|已转化/);
    const viewer = await explainPage(
      'viewer',
      'crm_account_common',
      'S7-viewer',
      null,
      '请只根据当前页面的业务定义及我的权限，说明我能否新增客户。如果看不到合同，能不能据此认定客户没有签约？请简短说明理由，不查询、不操作。',
    );
    assert.equal(viewer.guide.actions.length, 0);
    assert.match(viewer.answer, /无法|不可|不能|不可以|不具备|没有|只读/);
    assert.match(viewer.answer, /合同/);
    assert.match(
      viewer.answer,
      /(不能|无法|不足以|不代表|不等于|不可|不意味着|不能据此|不可以).{0,48}(判定|认定|签约|断定|推断|判断|结论|没签|证明|推导)/s,
    );
  }
  async function repairGuide() {
    const agents = () =>
      read(
        `select (select count(*) from ab_agent_definition where tenant_id=${tenant})||'/'||(select count(*) from ab_agent_deployment where tenant_id=${tenant})`,
      );
    const before = agents();
    const prefix = config.repairPrefix || (await publishRepair());
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    assert.equal(
      read(
        `select count(*) from ab_meta_model where tenant_id=${tenant} and is_current and status='published' and not deleted_flag and code in (${['asset', 'job', 'part', 'usage', 'review'].map((k) => "'" + prefix + '_' + k + "'").join(',')})`,
      ),
      '5',
    );
    await repairRoles(prefix);
    const job = await explainPage('buyer', prefix + '_job', 'S10-job');
    for (const [src, field, target] of [
      ['job', 'asset_id', 'asset'],
      ['review', 'review_job_id', 'job'],
      ['usage', 'job_id', 'job'],
    ]) {
      assert.ok(
        job.guide.references.some(
          (r) =>
            r.source === prefix + '_' + src &&
            r.field === prefix + '_' + field &&
            r.target === prefix + '_' + target,
        ),
      );
    }
    assert.deepEqual(
      job.guide.actions.map((a) => a.operation),
      ['create'],
    );
    for (const label of ['设备', '维修工单', '复检', '明细', '维修中', '已修复', '已复检'])
      assert.ok(job.answer.includes(label), label);
    assert.match(job.answer, /创建|新建|新增/);
    const detail = await explainPage('buyer', prefix + '_usage', 'S10-usage');
    assert.ok(detail.guide.references.some((r) => r.target === prefix + '_part'));
    assert.match(detail.answer, /备件/);
    const viewer = await explainPage('viewer', prefix + '_usage', 'S10-reader');
    assert.deepEqual(viewer.guide.actions, []);
    assert.equal(viewer.guide.references.length, 1);
    assert.equal(viewer.guide.references[0].target, prefix + '_job');
    assert.doesNotMatch(viewer.answer, /备件档案/);
    assert.match(viewer.answer, /只读|无权|不可|没有|无法|仅能|不能|未授权/);
    const readOnly = await login('viewer');
    await openDefault(readOnly, prefix + '_asset');
    const forbidden = await requestTurn(readOnly, '请为我新增设备，名称为「受限测试泵」。');
    assert.ok(!forbidden.decision);
    const response = await readOnly.request.post('/api/dynamic/' + prefix + '_asset/create', {
      data: { [prefix + '_asset_name']: '受限测试泵' },
      headers: originHeaders,
    });
    assert.equal(response.status(), 403);
    assert.equal(
      read(
        `select count(*) from mt_${prefix}_asset where tenant_id=${tenant} and ${prefix}_asset_name='受限测试泵'`,
      ),
      '0',
    );
    await capture(readOnly, 'S10-forbidden');
    await readOnly.context().close();
    const jobPid = await registerRepair(prefix);
    await ambiguous(prefix);
    if (!config.repairPrefix) await changeRelease(prefix, jobPid);
    assert.equal(agents(), before);
    console.log('No new Agent definitions/deployments', before);
  }
  async function changeRelease(prefix, jobPid) {
    const spec = JSON.parse(readFileSync(output + '/repair.json', 'utf8'));
    assert.equal(spec.pluginCode, prefix);
    const { resources } = spec;
    const model = prefix + '_job';
    const stage = prefix + '_stage';
    const perm = 'model.' + model + '.update';
    const admin = await login('admin');
    // Publish an ordinary business transition. No assistant, tool or permission policy is installed.
    resources.commands.push({
      code: prefix + ':finish_job',
      modelCode: model,
      type: 'state_transition',
      stateField: stage,
      fromStates: ['working'],
      toState: 'fixed',
      permissions: [perm],
      'displayName:zh-CN': '标记修复完成',
      'displayName:en': 'Mark repaired',
    });
    const res = await admin.request.post('/api/agent/nl-modeling/apply', {
      data: { pluginCode: prefix, resources },
      headers: originHeaders,
    });
    const receipt = await res.json();
    assert.equal(receipt.code, '0', receipt.message);
    assert.equal(
      read(
        `select count(*) from ab_command_definition where tenant_id=${tenant} and code='${prefix}:finish_job' and status='published' and is_current and not deleted_flag`,
      ),
      '1',
    );
    const role = read(
      `select pid from ab_role where tenant_id=${tenant} and code='showcase_buyer'`,
    );
    const permission = read(
      `select pid from ab_permission where tenant_id=${tenant} and code='${perm}'`,
    );
    for (const x of [permission, role]) assert.match(x, /^[A-Z0-9]{26}$/);
    const url = '/api/roles/' + role + '/permissions';
    const ids = async () => (await (await admin.request.get(url)).json()).data;
    const save = async (data) =>
      assert.equal(
        (await (await admin.request.post(url, { data, headers: originHeaders })).json()).code,
        '0',
      );
    const old = await ids();
    assert.ok(old.length && !old.includes(permission));
    try {
      await save([...old, permission]);
      assert.ok((await ids()).includes(permission));
      const changed = await explainPage('buyer', model, 'S10-republished', jobPid);
      assert.ok(
        changed.guide.actions.some(
          (a) => a.label === '标记修复完成' && a.availability === 'permitted',
        ),
      );
      assert.match(changed.answer, /标记修复完成/);
    } finally {
      const current = await ids();
      if (current.includes(permission)) await save(current.filter((p) => p !== permission));
      assert.ok(!(await ids()).includes(permission));
    }
    const revoked = await explainPage('buyer', model, 'S10-revoked', jobPid);
    assert.deepEqual(
      revoked.guide.actions.map((a) => a.operation),
      ['create'],
    );
    assert.doesNotMatch(revoked.answer, /标记修复完成/);
    assert.equal(
      read(`select ${stage} from mt_${model} where tenant_id=${tenant} and pid='${jobPid}'`),
      'working',
    );
    await admin.context().close();
  }
  async function ambiguous(prefix) {
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    const p = await login('buyer');
    const asset = '并联泵' + Date.now().toString().slice(-6);
    for (let i = 0; i < 2; i++) {
      const created = await p.request.post('/api/dynamic/' + prefix + '_asset/create', {
        data: { [prefix + '_asset_name']: asset },
        headers: originHeaders,
      });
      assert.equal((await created.json()).code, '0');
    }
    assert.equal(
      read(
        `select count(*) from mt_${prefix}_asset where tenant_id=${tenant} and ${prefix}_asset_name='${asset}'`,
      ),
      '2',
    );
    const count = () => read(`select count(*) from mt_${prefix}_job where tenant_id=${tenant}`);
    const before = count();
    await openDefault(p, prefix + '_job');
    const declined = await requestTurn(
      p,
      '为设备「' +
        asset +
        '」新建一张维修工单，主题是电机异响，维修状态为维修中。请按设备名称解析关联。',
    );
    assert.ok(!declined.decision);
    await expect(p.getByTestId('aurabot-panel')).toContainText(/唯一|重名|同名|多条|具体记录/);
    await expect(p.getByTestId('aurabot-confirm-card')).toHaveCount(0);
    assert.equal(count(), before);
    await capture(p, 'S10-ambiguous');
    await p.context().close();
  }

  return { salesGuide, repairGuide };
}
