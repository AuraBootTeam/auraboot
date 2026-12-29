import { deadline } from './deadline.mjs';
import { repairWatch } from './repair-watch.mjs';
import { observations } from './monitor.mjs';
import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

export function operations({
  waitForRestart,
  config,
  tenant,
  output,
  login,
  list,
  ask,
  read,
  capture,
  post,
  insert,
}) {
  async function button(page, op, id) {
    const panel = page.getByTestId('analysis-panel').last();
    const pending = page.waitForResponse(
      (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
    );
    await panel.getByTestId('analysis-' + op).click({ timeout: 10000 });
    const response = await pending;
    const body = await response.json();
    console.log(
      'action',
      op,
      response.status(),
      body.code,
      body.data?.state,
      body.data?.rows?.map((r) => r.status),
    );
    assert.equal(body.code, '0');
    const receipt = body.data;
    await expect(panel.getByTestId('analysis-line')).toHaveCount(receipt.rows.length);
    if (id) {
      writeFileSync(output + '/' + id + '-action.json', JSON.stringify(receipt));
      await panel.scrollIntoViewIfNeeded();
      await capture(page, id);
    }
    return receipt;
  }
  async function confirmOne(page, id, label) {
    const scope = await button(page, 'confirm');
    assert.equal(scope.state, 'running');
    const result = await button(page, 'next', id);
    assert.equal(result.state, 'finished');
    const row = result.rows.find((r) => r.status === 'success');
    assert.match(row.result, /^[A-Z0-9]{26}$/);
    const popup = page.waitForEvent('popup');
    await page
      .getByTestId('analysis-panel')
      .last()
      .getByRole('link', { name: '查看办理结果' })
      .first()
      .click();
    const detail = await popup;
    await expect(detail.locator('body')).toContainText(label, { timeout: 20000 });
    // The title renders before the asynchronous relationship label.
    await expect(detail.getByText(row.label, { exact: true }).first()).toBeVisible({
      timeout: 20000,
    });
    assert.ok(detail.url().endsWith('/view/' + row.result));
    await capture(detail, id === 'A2' ? 'A3' : 'A6');
    return row.result;
  }
  async function accounts(batch = false, change = false) {
    const mark = '办理' + Date.now().toString().slice(-7);
    const sales = await login('sales');
    const cmd = (code, payload) =>
      post(sales, 'meta/commands/execute/crm:' + code, {
        clientRequestId: crypto.randomUUID(),
        payload,
      });
    const ids = [];
    for (let i = 0; i < (batch ? 5 : 1); i++) {
      const name = mark + i;
      await cmd('create_account', { crm_acc_name: name, crm_acc_rating: 'A' });
      const pid = read(
        `select pid from mt_crm_account_common where tenant_id=${tenant} and crm_acc_name='${name}'`,
      );
      assert.match(pid, /^[A-Z0-9]{26}$/);
      ids.push(pid);
      await cmd('create_opportunity', {
        crm_opp_name: name,
        crm_opp_account_id: pid,
        crm_opp_expected_amount: 260000,
        crm_opp_currency_code: 'CNY',
      });
    }
    const count = () =>
      read(
        `select count(*) from mt_crm_activity_common where tenant_id=${tenant} and crm_act_type='task' and crm_act_related_model='crm_account_common' and crm_act_related_id in ('${ids.join("','")}')`,
      );
    async function task(pid) {
      await cmd('create_activity', {
        crm_act_subject: mark + '既有待办',
        crm_act_type: 'task',
        crm_act_source: 'manual',
        crm_act_status: 'open',
        crm_act_related_model: 'crm_account_common',
        crm_act_related_id: pid,
      });
    }
    if (batch) await task(ids[0]);
    const page = await list('sales', 'crm_account_common', mark);
    const question =
      '当前筛选结果里，哪些客户有单笔预期金额大于20万元的未关闭商机，且最近30天没有有效跟进？未关闭按发现、资格确认、方案提报、商务谈判四个阶段，有效跟进按最近动态中活动日期在近30天的电话或拜访。只核对可见记录。';
    const query = async (id) => {
      await ask(page, id, question, (hit) =>
        assert.deepEqual(
          hit?.rows,
          ids.map((_, i) => mark + i),
        ),
      );
    };
    await query(batch ? 'B-query' : 'A-query');
    const preview = await button(page, 'preview');
    if (!batch) {
      assert.equal(preview.action, '创建跟进任务');
      assert.equal(count(), '0');
      await page.getByTestId('analysis-panel').last().scrollIntoViewIfNeeded();
      await capture(page, 'A1');
      const pid = await confirmOne(page, 'A2', mark);
      assert.equal(count(), '1');
      assert.equal(
        read(
          `select crm_act_related_id from mt_crm_activity_common where tenant_id=${tenant} and pid='${pid}' and crm_act_ext->>'status'='open'`,
        ),
        ids[0],
      );
      return;
    }
    assert.equal(preview.rows[0].status, 'duplicate');
    const panel = page.getByTestId('analysis-panel').last();
    await panel.getByRole('checkbox').last().uncheck();
    await capture(page, 'B1');
    const confirmation = await button(page, 'confirm');
    assert.deepEqual(
      confirmation.rows.map((r) => r.status),
      ['duplicate', 'pending', 'pending', 'pending', 'excluded'],
    );
    assert.equal(count(), '1');
    if (change) {
      await cmd('create_activity', {
        crm_act_subject: mark + '临时联络',
        crm_act_type: 'call',
        crm_act_source: 'manual',
        crm_act_date: new Date().toISOString(),
        crm_act_content: '已沟通',
        crm_act_related_model: 'crm_account_common',
        crm_act_related_id: ids[2],
      });
      const responses = [];
      page.on('response', (r) => {
        if (r.url().endsWith('/actions') && r.request().method() === 'POST') responses.push(r);
      });
      await panel.getByTestId('analysis-run').click();
      await expect(panel).toContainText('部分未完成', { timeout: 45000 });
      assert.equal(responses.length, 3);
      const last = (await responses.at(-1).json()).data;
      assert.deepEqual(
        last.rows.map((row) => row.status),
        ['duplicate', 'success', 'conflict', 'success', 'excluded'],
      );
      const first = responses[0].request();
      const replay = await page.request.post(first.url(), {
        headers: { Origin: config.baseURL, Referer: config.baseURL + '/' },
        data: first.postDataJSON(),
      });
      assert.deepEqual((await replay.json()).data, last);
      assert.equal(count(), '3');
      await capture(page, 'B6');
      writeFileSync(output + '/B6.json', JSON.stringify(last));
      return;
    }
    const step = await button(page, 'next');
    assert.equal(count(), '2');
    const paused = await button(page, 'pause', 'B2');
    assert.equal(paused.state, 'paused');
    const link = page.getByTestId('analysis-download').last();
    await task(ids[2]);
    await button(page, 'resume');
    const duplicate = await button(page, 'next');
    assert.equal(duplicate.rows[2].status, 'duplicate');
    const done = await button(page, 'next', 'B3');
    assert.equal(done.rows[1].result, step.rows[1].result);
    assert.deepEqual(
      done.rows.map((r) => r.status),
      ['duplicate', 'success', 'duplicate', 'success', 'excluded'],
    );
    assert.equal(count(), '4');
    if (await link.isVisible()) {
      const download = page.waitForEvent('download', { timeout: 8000 });
      await button(page, 'export');
      await (await download).saveAs(output + '/B3.csv');
    }
    await query('B-new');
    await button(page, 'preview');
    await button(page, 'confirm');
    assert.equal((await button(page, 'cancel', 'B4')).state, 'cancelled');
    assert.equal(count(), '4');
  }
  async function inspections() {
    const p = config.insightPrefix;
    assert.match(p, /^fix_[a-f0-9]{6}$/);
    const mark = '复查' + Date.now().toString().slice(-7);
    const buyer = await login('buyer');
    const add = (model, row) => insert(buyer, p, model, row);
    const asset = await add('asset', { asset_name: mark + '设备' });
    const ids = [];
    for (const [i, stage] of ['fixed', 'working'].entries()) {
      ids.push(
        await add('job', {
          subject: mark + i,
          asset_id: asset,
          stage,
          fault: '轴承',
          occurred: read('select current_date'),
        }),
      );
    }
    const page = await list('buyer', p + '_job', mark);
    async function query(id) {
      await ask(
        page,
        id,
        '当前列表中哪些维修工单的维修状态为已修复且故障分类是轴承？只返回符合条件的记录。',
        (hit) => assert.deepEqual(hit?.rows, [mark + '0']),
      );
    }
    await query('A4-query');
    const initial = await button(page, 'preview', 'A4');
    assert.equal(initial.action, '发起复检');
    assert.match(initial.rows[0].evidence, /同类故障 2 次/);
    const result = await confirmOne(page, 'A5', mark);
    const rows = () =>
      read(
        `select pid from mt_${p}_review where tenant_id=${tenant} and ${p}_review_job_id='${ids[0]}'`,
      );
    assert.equal(rows(), result);
    await query('A7-query');
    assert.equal((await button(page, 'preview', 'A7')).rows[0].status, 'duplicate');
    assert.equal(rows(), result);
  }
  async function recoverAction() {
    const id = process.env.AURA_FAILED_ANALYSIS;
    assert.match(id, /^[a-f0-9]{32}$/);
    const sales = await login('sales');
    const viewer = await login('viewer');
    const url = '/api/ai/aurabot/analysis/' + id + '/actions';
    const data = (op, revision) => ({
      headers: { Origin: config.baseURL, Referer: config.baseURL + '/' },
      data: { op, revision, selected: [] },
    });
    const denied = await viewer.request.post(url, data('preview', 0));
    assert.ok(!(await denied.json()).data?.rows);
    async function apply(op, revision) {
      const body = await (await sales.request.post(url, data(op, revision))).json();
      assert.equal(body.code, '0');
      return body.data;
    }
    const previous = await apply('preview', 0);
    assert.equal(previous.state, 'partial');
    assert.deepEqual(
      previous.rows.map((row) => row.status),
      ['failed'],
    );
    const started = await apply('retry', previous.revision);
    assert.equal(started.state, 'running');
    const finished = await apply('next', started.revision);
    assert.equal(finished.state, 'finished');
    assert.deepEqual(await apply('next', started.revision), finished);
    const pid = finished.rows[0].result;
    assert.match(pid, /^[A-Z0-9]{26}$/);
    assert.equal(
      read(
        `select count(*) from mt_crm_activity_common where tenant_id=${tenant} and crm_act_related_id=(select crm_act_related_id from mt_crm_activity_common where tenant_id=${tenant} and pid='${pid}') and crm_act_type='task'`,
      ),
      '1',
    );
    writeFileSync(output + '/recovery.json', JSON.stringify({ previous, started, finished }));
    await sales.goto('/p/' + finished.target + '/view/' + pid);
    await expect(sales.locator('body')).toContainText(finished.rows[0].label);
    await capture(sales, 'B-recovered');
  }
  return {
    ...observations({
      waitForRestart,
      config,
      tenant,
      login,
      list,
      ask,
      read,
      capture,
      post,
      output,
      button,
    }),
    startDeadlineSoak: () =>
      deadline({
        config,
        tenant,
        login,
        list,
        ask,
        read,
        capture,
        insert,
        output,
        button,
        soak: true,
      }),
    deadline: () =>
      deadline({ config, tenant, login, list, ask, read, capture, insert, output, button }),
    repairWatch: () =>
      repairWatch({ config, tenant, login, list, ask, read, capture, insert, output, button }),
    changedBatch: () => accounts(true, true),
    recoverAction,
    actions: () => accounts(false),
    batch: () => accounts(true),
    inspections,
  };
}
