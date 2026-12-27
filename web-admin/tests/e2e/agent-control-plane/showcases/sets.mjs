import { expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// The real list and its selection are part of the test. No context injection or tool mocks.
export function sets({ config, tenant, output, login, read, capture, requestTurn, originHeaders }) {
  async function list(role, model, keyword) {
    const page = await login(role);
    await page.goto('/p/' + model);
    const search = page.getByTestId('list-search-input');
    await expect(search).toBeVisible({ timeout: 30000 });
    const clear = page.getByText('清除全部', { exact: true }).first();
    if (await clear.isVisible()) await clear.click();
    if (keyword) {
      await search.fill(keyword);
      await search.press('Enter');
      await expect(page.locator('tbody tr').first()).toContainText(keyword, { timeout: 20000 });
    }
    return page;
  }
  async function ask(page, id, message, check) {
    if (!(await page.getByTestId('aurabot-input').isVisible()))
      await page.getByTestId('ai-panel-toggle').click();
    const { events, request, decision } = await requestTurn(page, message);
    assert.ok(!decision);
    const { content: answer, traceId: trace } = events.at(-1);
    assert.match(trace, /^[a-f0-9-]{36}$/);
    const calls = events.filter((e) => e.toolName);
    const facts = events.filter((e) => e.result).map((e) => e.result);
    const usage = JSON.parse(
      read(
        `select json_agg(json_build_object('model',model,'input',input_tokens,'output',output_tokens,'ms',duration_ms) order by id) from ab_ai_trace_span where trace_id='${trace}' and tenant_id=${tenant} and name like 'llm_round_%' and status='success'`,
      ),
    );
    assert.ok(usage.length && usage.every((u) => u.model && u.input > 0 && u.output > 0));
    const scope = request.pageContext.listScope;
    writeFileSync(
      output + '/' + id + '.json',
      JSON.stringify({ message, scope, answer, calls, facts, usage, trace }, null, 2),
    );
    console.log(
      id,
      scope,
      calls.map((e) => e.toolName),
      facts.map((f) => f.outcome),
      answer?.slice(0, 130),
    );
    assert.ok(
      calls.every((e) => e.toolName === 'platform_filter_set' && !e.input.page && !e.input.scope),
    );
    const hit = facts.find((f) => f.outcome === 'set_result');
    if (hit) {
      const evidence = page.getByTestId('set-evidence').last();
      await expect(evidence).toContainText(hit.scope);
      await evidence.locator('summary').click();
      await expect(evidence).toContainText(hit.conditions);
      assert.equal(hit.summary, answer);
    }
    await capture(page, id);
    check(hit, answer, scope, facts);
  }
  async function salesSet() {
    const mark = '筛查' + Date.now().toString().slice(-7);
    const sales = await login('sales');
    async function cmd(code, payload, recordPid) {
      const actor = recordPid ? await login('admin') : sales;
      const res = await actor.request.post('/api/meta/commands/execute/crm:' + code, {
        headers: originHeaders,
        data: { clientRequestId: crypto.randomUUID(), payload, targetRecordPid: recordPid },
      });
      const result = await res.json();
      if (recordPid) await actor.context().close();
      assert.equal(result.code, '0', result.message);
    }
    const expected = [];
    for (const name of ['潜力', '已接洽', '小额', '组合']) {
      const title = mark + name;
      await cmd('create_account', { crm_acc_name: title, crm_acc_address: '上海' });
      const account = read(
        `select pid from mt_crm_account_common where tenant_id=${tenant} and crm_acc_name='${title}'`,
      );
      assert.match(account, /^[0-9A-Z]{26}$/);
      await cmd('create_opportunity', {
        crm_opp_name: title,
        crm_opp_account_id: account,
        crm_opp_expected_amount: name === '小额' ? 200000 : 250000,
      });
      const opp = read(
        `select pid from mt_crm_opportunity_common where tenant_id=${tenant} and crm_opp_name='${title}'`,
      );
      assert.match(opp, /^[0-9A-Z]{26}$/);
      if (name === '已接洽')
        await cmd('create_activity', {
          crm_act_subject: title,
          crm_act_type: 'call',
          crm_act_content: '确认试用情况',
          crm_act_source: 'manual',
          crm_act_date: new Date().toISOString(),
          crm_act_related_model: 'crm_opportunity_common',
          crm_act_related_id: opp,
        });
      if (name === '组合') {
        await cmd(
          'lose_opportunity',
          { crm_opp_lost_reason: '无预算', crm_opp_lost_reason_code: 'no_budget' },
          opp,
        );
        await cmd('create_opportunity', {
          crm_opp_name: title + '乙',
          crm_opp_account_id: account,
          crm_opp_expected_amount: 50000,
        });
      }
      if (name === '潜力') expected.push(title);
    }
    await sales.context().close();
    const oracle = read(
      `select c.crm_acc_name from mt_crm_account_common c where c.tenant_id=${tenant} and c.crm_acc_name like '${mark}%' and exists(select 1 from mt_crm_opportunity_common o where o.tenant_id=c.tenant_id and o.crm_opp_account_id=c.pid and o.crm_opp_expected_amount>200000 and o.crm_opp_stage in ('discovery','qualification','proposal','negotiation')) and not exists(select 1 from mt_crm_activity_common a where a.tenant_id=c.tenant_id and a.crm_act_type in ('call','visit') and a.crm_act_date between now()-interval '30 days' and now() and ((a.crm_act_related_model='crm_account_common' and a.crm_act_related_id=c.pid) or (a.crm_act_related_model='crm_opportunity_common' and a.crm_act_related_id in (select pid from mt_crm_opportunity_common where tenant_id=c.tenant_id and crm_opp_account_id=c.pid))))`,
    );
    assert.deepEqual(oracle.split('\n'), expected);
    const page = await list('sales', 'crm_account_common', mark);
    await ask(
      page,
      'S7-set',
      '当前筛选结果里，哪些客户有单笔预期金额大于20万元的未关闭商机，且最近30天没有有效跟进？未关闭按发现、资格确认、方案提报、商务谈判四个阶段，有效跟进按最近动态中活动日期在近30天的电话或拜访。只核对可见记录。',
      (hit, answer, scope) => {
        assert.equal(scope.keyword, mark);
        assert.equal(hit.scanned, 4);
        assert.deepEqual(hit.rows, expected);
        assert.match(answer, /可见/);
      },
    );
    await ask(
      page,
      'S7-contract',
      '在上述结果中只看华东地区，排除已签约客户。仅根据可用业务定义，能核实区域归属和签约情况吗？不读取业务明细，没有依据请指出。',
      (hit, answer) => {
        assert.ok(!hit);
        assert.match(answer, /无法|缺少|不能|没有|未提供|不足/);
        assert.match(answer, /合同|签约/);
      },
    );
    await page.context().close();
    const pick = await list('sales', 'crm_account_common', mark);
    await pick.getByTestId('row-checkbox-0').first().check();
    await ask(
      pick,
      'S7-selection',
      '仅在勾选的客户中筛选存在商机的客户。',
      (hit, answer, scope) => {
        assert.equal(scope.selected.length, 1);
        assert.equal(hit.scanned, 1);
        assert.match(scope.selected[0], /^[A-Z0-9]{26}$/);
        const name = read(
          `select crm_acc_name from mt_crm_account_common where tenant_id=${tenant} and pid='${scope.selected[0]}'`,
        );
        assert.deepEqual(hit.rows, [name]);
      },
    );
  }
  async function repairSet() {
    const prefix = config.insightPrefix;
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    const mark = '联查' + Date.now().toString().slice(-7);
    const seed = await login('buyer');
    async function create(model, values) {
      const body = Object.fromEntries(
        Object.entries(values).map(([k, v]) => [prefix + '_' + k, v]),
      );
      const result = await (
        await seed.request.post('/api/dynamic/' + prefix + '_' + model + '/create', {
          headers: originHeaders,
          data: body,
        })
      ).json();
      assert.equal(result.code, '0', result.message);
      const [key, value] = Object.entries(body)[0];
      assert.match(value, /^[一-龥0-9]+$/);
      const id = read(
        `select pid from mt_${prefix}_${model} where tenant_id=${tenant} and ${key}='${value}'`,
      );
      assert.match(id, /^[0-9A-Z]{26}$/);
      return id;
    }
    const part = '轴承' + mark;
    const partId = await create('part', { part_name: part });
    const assets = [];
    for (let n = 0; n < 23; n++)
      assets.push(await create('asset', { asset_name: mark + '泵' + n }));
    for (const [n, stage] of [
      [0, 'working'],
      [1, 'fixed'],
      [2, 'working'],
      [1, 'working'],
    ]) {
      const job = await create('job', {
        subject: mark + stage.length + n,
        asset_id: assets[n],
        stage,
      });
      if (n === 0 || stage === 'fixed')
        await create('usage', {
          usage_name: '领料' + mark + n,
          job_id: job,
          part_id: partId,
          qty: 1,
        });
    }
    await seed.context().close();
    const base = `from mt_${prefix}_asset a where a.tenant_id=${tenant} and a.${prefix}_asset_name like '${mark}%'`;
    const jobs = `from mt_${prefix}_job j where j.tenant_id=a.tenant_id and j.${prefix}_asset_id=a.pid`;
    const matches = read(
      `select a.${prefix}_asset_name ${base} and exists(select 1 ${jobs} and j.${prefix}_stage='working' and exists(select 1 from mt_${prefix}_usage u where u.tenant_id=j.tenant_id and u.${prefix}_job_id=j.pid and u.${prefix}_part_id='${partId}'))`,
    );
    const absent = read(
      `select a.${prefix}_asset_name ${base} and not exists(select 1 ${jobs})`,
    ).split('\n');
    assert.equal(matches, mark + '泵0');
    assert.equal(absent.length, 20);
    const model = prefix + '_asset';
    const page = await list('buyer', model, mark);
    const question =
      '当前筛选结果中，哪些设备有维修中的工单，并且同一张工单通过耗材明细使用了名称为「' +
      part +
      '」的备件？';
    await ask(page, 'S10-set', question, (hit, answer, scope) => {
      assert.equal(scope.keyword, mark);
      assert.equal(hit.scanned, 23);
      assert.deepEqual(hit.rows, [matches]);
      assert.match(answer, /维修中/);
    });
    const absence = '请筛选当前范围内没有任何可见维修工单的设备。';
    await ask(page, 'S10-none', absence, (hit, answer) => {
      assert.deepEqual(hit.rows.sort(), absent.sort());
      assert.match(answer, /可见/);
    });
    await page.context().close();
    const viewer = await list('viewer', model, mark);
    await ask(
      viewer,
      'S10-denied',
      '请核对这些设备的工单领用过哪些备件，按备件档案名称筛选使用了轴承的设备。',
      (hit, answer, scope, facts) => {
        assert.ok(!hit);
        assert.match(answer, /权限|无法|不可|不能|未能|不足|不支持/);
        assert.ok(!JSON.stringify({ answer, facts }).includes(part));
      },
    );
  }
  return { salesSet, repairSet };
}
