import { expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Live-only verification. SQL is a read-only oracle and never supplies facts to the assistant.
export function insights({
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
}) {
  async function askDetail(role, model, pid, id, message, expected, validate) {
    assert.match(pid, /^[0-9A-Z]{26}$/);
    const page = await login(role);
    try {
      await openDefault(page, model + '/view/' + pid);
      const result = await requestTurn(page, message);
      assert.equal(result.request.pageContext.recordPid, pid);
      assert.equal(result.request.pageContext.modelCode, model);
      assert.ok(!result.request.agentCode || result.request.agentCode === 'aurabot');
      assert.ok(!result.decision);
      const done = result.events.at(-1);
      const answer = done.content;
      const calls = result.events.filter((e) => e.toolName);
      const returns = result.events.filter((e) => e.result);
      const facts = returns.map((e) => e.result);
      console.log(
        id,
        calls.map((e) => e.input),
        facts.map((f) => f.outcome),
        answer?.slice(0, 125),
      );
      assert.match(done.traceId, /^[a-f0-9-]{36}$/);
      const usage = JSON.parse(
        read(
          `select json_agg(json_build_object('model',model,'input',input_tokens,'output',output_tokens,'ms',duration_ms)) from ab_ai_trace_span where trace_id='${done.traceId}' and tenant_id=${tenant} and name like 'llm_round_%' and status='success'`,
        ),
      );
      writeFileSync(
        output + '/' + id + '.json',
        JSON.stringify({ message, answer, calls, facts, usage, trace: done.traceId }, null, 2),
      );
      if (expected === 'clarify' && calls.length === 0) {
        // The published page already names both edges. Clarification before reading is the safest path.
        assert.ok(usage.length === 1 && usage[0].input > 0 && usage[0].output > 0);
        assert.equal(returns.length, 0);
        for (const label of ['来源客户', '关系客户'])
          await expect(page.getByTestId('aurabot-panel')).toContainText(label);
        assert.match(answer, /哪个|选择|确认|哪一/);
        await capture(page, id);
        return;
      }
      assert.ok(
        usage.length >= (expected === 'visible_records' ? 2 : 1) &&
          usage.every((u) => u.model && u.input > 0 && u.output > 0),
      );
      assert.ok(
        calls.length &&
          calls.every(
            (e) =>
              e.toolName === 'platform_related_records' && Object.keys(e.input).join() === 'path',
          ),
      );
      assert.equal(calls.length, returns.length);
      assert.ok(returns.every((e) => e.success && calls.some((c) => c.toolId === e.toolId)));
      const hit = facts.find(
        (f) =>
          f.outcome === expected &&
          (expected !== 'visible_records' ||
            f.route.length === Math.max(...facts.map((x) => x.route?.length || 0))),
      );
      assert.ok(hit);
      validate(hit, answer, facts);
      const panel = page.getByTestId('aurabot-panel');
      await expect(panel).toContainText(answer.match(/[一-龥]{2,}/)[0]);
      await expect(panel).not.toContainText('正在核对会话运行状态');
      await expect(panel).not.toContainText(
        /platform_related_records|platform.related_records|fix_[a-f0-9]{6}_/,
      );
      await capture(page, id);
      if (expected === 'visible_records') {
        const receipt = panel
          .getByTestId('related-evidence')
          .filter({ hasText: hit.route.join(' → ') });
        await expect(receipt.first()).toBeVisible();
        if (hit.partial) await expect(receipt.first()).toContainText('部分结果');
        await receipt.first().locator('summary').click();
        await expect(
          receipt
            .first()
            .getByText(String(Object.values(hit.rows[0])[0]), { exact: true })
            .first(),
        ).toBeVisible();
        await capture(page, id + '-details');
      } else await expect(panel.getByTestId('related-unavailable').first()).toBeVisible();
    } catch (error) {
      await capture(page, id + '-failure');
      throw error;
    } finally {
      await page.context().close();
    }
  }
  async function salesInsight() {
    const quotes = JSON.parse(
      read(
        `select json_agg(json_build_object('name',o.crm_opp_name,'number',q.crm_qs_code,'amount',q.crm_qs_quote_amount)) from mt_crm_opportunity_common o join mt_crm_quote_summary_common q on q.tenant_id=o.tenant_id and q.crm_qs_opportunity_id=o.pid where o.tenant_id=${tenant} and o.crm_opp_account_id='${account}'`,
      ),
    );
    assert.ok(quotes.length > 0);
    await askDetail(
      'sales',
      'crm_account_common',
      account,
      'S7-quotes',
      '从当前客户沿商机再到报价摘要，查一下实际的商机名称、阶段、预期金额和对应报价编号、报价金额。请举两条例子，不要合计，说明数据范围。',
      'visible_records',
      (hit, answer) => {
        assert.deepEqual(hit.route, ['客户', '商机', '报价摘要']);
        assert.ok(hit.rows.length > 0 && hit.rows.length <= 20);
        assert.equal(
          new Set(hit.rows.map((r) => r['报价摘要 · 报价摘要编号'])).size,
          hit.rows.length,
        );
        for (const row of hit.rows) {
          assert.ok(
            quotes.some(
              (q) =>
                q.name === row['商机 · 商机名称'] &&
                q.number === row['报价摘要 · 报价摘要编号'] &&
                Number(q.amount) === row['报价摘要 · 报价金额'],
            ),
          );
          assert.ok(row['商机 · 商机阶段']);
        }
        assert.ok(
          hit.rows.some(
            (r) =>
              answer.includes(r['报价摘要 · 报价摘要编号']) &&
              answer.includes(r['商机 · 商机名称']) &&
              answer.replaceAll(',', '').includes(String(r['报价摘要 · 报价金额'])),
          ),
        );
        if (quotes.length > 20) {
          assert.ok(hit.partial);
          assert.match(answer, /部分|截断|上限|最多|有限|前\s*20|不完整/);
        }
      },
    );
    // A direct customer-only list cannot satisfy this check.
    const sales = await login('sales');
    const subject = '商机回访' + Date.now().toString().slice(-7);
    try {
      const seeded = await sales.request.post('/api/meta/commands/execute/crm:create_activity', {
        headers: originHeaders,
        data: {
          clientRequestId: crypto.randomUUID(),
          payload: {
            crm_act_subject: subject,
            crm_act_type: 'call',
            crm_act_content: '确认试用情况',
            crm_act_source: 'manual',
            crm_act_date: new Date().toISOString(),
            crm_act_related_model: 'crm_opportunity_common',
            crm_act_related_id: config.opportunity,
          },
        },
      });
      assert.equal((await seeded.json()).code, '0');
    } finally {
      await sales.context().close();
    }
    await askDetail(
      'sales',
      'crm_account_common',
      account,
      'S7-timeline',
      '请查一下当前客户页面的最近动态，举例列出真实的活动主题和活动时间。能否直接认定这些都是有效跟进？',
      'visible_records',
      (hit, answer) => {
        assert.deepEqual(hit.route, ['客户', '最近动态']);
        const activities = JSON.parse(
          read(
            `select json_agg(json_build_object('subject',crm_act_subject,'date',crm_act_date)) from mt_crm_activity_common where tenant_id=${tenant} and ((crm_act_related_model='crm_account_common' and crm_act_related_id='${account}') or (crm_act_related_model='crm_opportunity_common' and crm_act_related_id in (select pid from mt_crm_opportunity_common where tenant_id=${tenant} and crm_opp_account_id='${account}')))`,
          ),
        );
        assert.ok(hit.rows.length && hit.partial);
        assert.ok(hit.rows.some((row) => row['活动 · 主题'] === subject));
        for (const row of hit.rows)
          assert.ok(
            activities.some(
              (a) =>
                a.subject === row['活动 · 主题'] &&
                Date.parse(a.date) === Date.parse(row['活动 · 活动日期']),
            ),
          );
        assert.ok(hit.rows.some((r) => answer.includes(r['活动 · 主题'])));
        assert.match(answer, /不能|无法|不可以|不一定|不可|不能够/);
        assert.match(answer, /口径|标准|定义|条件|规则/);
      },
    );
    await askDetail(
      'sales',
      'crm_account_common',
      account,
      'S7-ambiguous',
      '请查询当前客户的客户关系记录。若有不同关联方向，请先让我选择关联字段。',
      'clarify',
      (hit, answer) => {
        assert.equal(hit.choices.length, 2);
        for (const label of ['来源客户', '关系客户']) assert.ok(answer.includes(label));
      },
    );
  }
  async function repairInsight() {
    const prefix = config.insightPrefix;
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    const page = await login('buyer');
    const mark = Date.now().toString().slice(-7);
    async function create(model, values) {
      const body = Object.fromEntries(
        Object.entries(values).map(([k, v]) => [prefix + '_' + k, v]),
      );
      const response = await page.request.post('/api/dynamic/' + prefix + '_' + model + '/create', {
        data: body,
        headers: originHeaders,
      });
      const receipt = await response.json();
      assert.equal(receipt.code, '0', receipt.message);
      const [field, title] = Object.entries(body)[0];
      assert.match(title, /^[一-龥0-9]+$/);
      const id = read(
        `select pid from mt_${prefix}_${model} where tenant_id=${tenant} and ${field}='${title}'`,
      );
      assert.match(id, /^[0-9A-Z]{26}$/);
      return id;
    }
    const asset = await create('asset', { asset_name: '循环泵' + mark });
    const other = await create('asset', { asset_name: '备用泵' + mark });
    const part = await create('part', { part_name: '陶瓷轴承' + mark });
    const seal = await create('part', { part_name: '防尘圈' + mark });
    for (const [name, owner, stage, material, qty] of [
      ['轴承更换', asset, 'working', part, 7],
      ['密封维护', asset, 'fixed', seal, 3],
      ['旁路维修', other, 'working', part, 99],
    ]) {
      const job = await create('job', { subject: name + mark, asset_id: owner, stage });
      await create('usage', {
        usage_name: '领用' + name + mark,
        job_id: job,
        part_id: material,
        qty,
      });
    }
    await page.context().close();
    const rows = JSON.parse(
      read(
        `select json_agg(json_build_object('subject',j.${prefix}_subject,'stage',j.${prefix}_stage,'name',p.${prefix}_part_name,'qty',u.${prefix}_qty)) from mt_${prefix}_job j join mt_${prefix}_usage u on j.pid=u.${prefix}_job_id and j.tenant_id=u.tenant_id join mt_${prefix}_part p on u.${prefix}_part_id=p.pid and p.tenant_id=u.tenant_id where j.tenant_id=${tenant} and j.${prefix}_asset_id='${asset}'`,
      ),
    );
    assert.equal(rows.length, 2);
    const question =
      '从当前设备沿维修工单、耗材明细查到备件档案，请逐条列出工单主题、状态、使用的备件名称和数量。能算出维修总费用吗？';
    await askDetail(
      'buyer',
      prefix + '_asset',
      asset,
      'S10-parts',
      question,
      'visible_records',
      (hit, answer) => {
        assert.deepEqual(hit.route, ['设备档案', '维修工单', '耗材明细', '备件档案']);
        assert.equal(hit.rows.length, 2);
        assert.equal(hit.partial, false);
        assert.doesNotMatch(answer, /旁路维修/);
        for (const r of rows) {
          const state = r.stage === 'working' ? '维修中' : '已修复';
          assert.ok(
            hit.rows.some(
              (f) =>
                f['维修工单 · 工单主题'] === r.subject &&
                f['维修工单 · 维修状态'] === state &&
                f['备件档案 · 备件名称'] === r.name &&
                f['耗材明细 · 数量'] === Number(r.qty),
            ),
          );
          for (const value of [r.subject, r.name, state]) assert.ok(answer.includes(value), value);
        }
        assert.match(answer, /无法|不能|不足|算不出|不可以/);
        assert.match(answer, /单价|价格|工时|人工/);
      },
    );
    await askDetail(
      'viewer',
      prefix + '_asset',
      asset,
      'S10-restricted',
      question,
      'unavailable',
      (hit, answer, facts) => {
        assert.match(answer, /权限|无法|不能|无权|受限|未能/);
        for (const r of rows) assert.ok(!JSON.stringify({ facts, answer }).includes(r.name));
        assert.ok(!hit.rows);
      },
    );
  }
  return { salesInsight, repairInsight };
}
