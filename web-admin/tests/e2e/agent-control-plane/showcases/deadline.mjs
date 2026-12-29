import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

export async function deadline({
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
  soak = false,
}) {
  const p = process.env.AURA_DEADLINE_APP;
  assert.match(p, /^obs_[a-f0-9]{6}$/);
  const buyer = await login('buyer');
  const mark = '到期' + Date.now().toString().slice(-8);
  const add = (model, values) => insert(buyer, p, model, values);
  const past = read('select current_date-2'),
    future = read('select current_date+7');
  const issue = (index, stage = 'live', deadline = past) =>
    add('ticket', {
      subject: mark + index,
      deadline,
      worth: index ? 100 : 10000,
      issued: 10,
      stage,
    });
  let seq = 10;
  const pay = (document_id, units) =>
    add('settlement', { line_name: mark + seq++, document_id, units });
  const extend = (origin_id, decision) =>
    add('extension', { request_name: mark + seq++, origin_id, decision, until_date: future });
  const first = await issue(0);
  await pay(first, 4);
  await extend(first, 'pending');
  await extend(await issue(1), 'approved');
  await pay(await issue(2), 10);
  await issue(3, 'void');
  await issue(4, 'live', future);
  const page = await list('buyer', p + '_ticket', mark);
  await ask(
    page,
    'S17-analysis',
    process.env.AURA_WEAK === '1'
      ? '帮我盯住这些外借资产，有哪些逾期风险？'
      : '请持续关注当前列表，哪些有效借用单已逾期且未还清？按应还日期和已批准延期至的最晚日期判断，用借出数量减去归还明细的归还数量，按资产价值从高到低，关联催还任务。只核对可见记录，不写入。',
    (hit) => {
      assert.equal(hit?.count, 1);
      assert.ok(hit?.rows[0].includes(mark + '0 · 剩余 6'));
    },
  );
  const endpoint = '/api/ai/aurabot/observations';
  const invoke = async (target, op) => {
    const [response] = await Promise.all([
      target
        .page()
        .waitForResponse(
          (r) =>
            r.url().endsWith(endpoint) &&
            r.request().method() === 'POST' &&
            r.request().postDataJSON()?.op === op,
        ),
      target.getByTestId('watch-' + op).click({ timeout: 12000 }),
    ]);
    const body = await response.json();
    console.log(op, response.status(), body.code);
    assert.equal(body.code, '0');
    return body.data;
  };
  const setup = page.getByTestId('analysis-actions').last();
  await setup.getByTestId('watch-open').click({ timeout: 10000 });
  await expect(setup).toContainText('持续关注到期事项');
  await setup.getByTestId('watch-interval').selectOption(soak ? '120' : '1');
  await setup.getByTestId('watch-budget').fill(soak ? '85' : '20');
  await capture(page, 'S17-plan');
  const monitor = (await invoke(setup, 'start')).entries.find((e) => e.conditions.includes(mark));
  assert.match(monitor.id, /^[a-f0-9]{32}$/);
  const db = (field) =>
    read(
      `select ${field} from ab_agent_analysis_monitor where tenant_id=${tenant} and pid='${monitor.id}'`,
    );
  const count = () =>
    read(
      `select count(*) from mt_${p}_reminder where tenant_id=${tenant} and ${p}_target_id='${first}'`,
    );
  const balance = () =>
    read(
      `select t.${p}_issued-coalesce(sum(s.${p}_units),0) from mt_${p}_ticket t left join mt_${p}_settlement s on s.${p}_document_id=t.pid and s.tenant_id=t.tenant_id where t.pid='${first}' and t.tenant_id=${tenant} group by t.${p}_issued`,
    );
  const row = buyer.getByTestId('observation-watch').filter({ hasText: mark });
  await page.context().close();
  let retained = false;
  try {
    if (soak) {
      await expect.poll(() => db('remaining'), { timeout: 30000 }).toBe('84');
      assert.equal(db('cadence'), '120');
      assert.equal(db("cases->0->>'pid'"), first);
      assert.equal(db("cases->0->>'status'"), 'overdue');
      assert.equal(count(), '0');
      assert.equal(balance(), '6');
      writeFileSync(
        output + '/soak.json',
        JSON.stringify({
          id: monitor.id,
          tenant,
          p,
          first,
          mark,
          start: db('checked_at'),
          intervalMinutes: 120,
          checks: 85,
        }),
      );
      retained = true;
      return;
    }
    await expect.poll(() => db('remaining'), { timeout: 30000 }).toBe('19');
    await buyer.goto('/aurabot/runs');
    assert.equal(balance(), '6');
    await expect(row).toContainText('剩余 6', { timeout: 15000 });
    await invoke(row, 'review');
    const preview = await button(buyer, 'preview', 'S17-preview');
    assert.equal(preview.rows.length, 1);
    assert.equal(count(), '0');
    await button(buyer, 'confirm');
    await button(buyer, 'next');
    assert.equal(count(), '1');
    await pay(first, 2);
    await invoke(row, 'check');
    assert.equal(balance(), '4');
    await expect(row).toContainText('剩余 4');
    await expect(row.getByTestId('watch-review')).toHaveCount(0);
    await capture(buyer, 'S17-partial');
    await extend(first, 'approved');
    await invoke(row, 'check');
    assert.equal(balance(), '4');
    assert.equal(count(), '1');
    assert.equal(db("cases->0->>'status'"), 'changed');
    await expect(row).toContainText('条件已变化，需复核');
    await expect(row.getByTestId('watch-review')).toHaveCount(0);
    await capture(buyer, 'S17-extended');
    await pay(first, 4);
    await invoke(row, 'check');
    await expect(row).toContainText('可见余额已清零');
    assert.equal(balance(), '0');
    assert.equal(count(), '1');
    await capture(buyer, 'S17-result');
    writeFileSync(
      output + '/S17-proof.json',
      JSON.stringify({
        first,
        count: count(),
        balance: balance(),
        cases: JSON.parse(db('cases::text')),
      }),
    );
  } finally {
    if (!retained) {
      const response = await buyer.request.post(endpoint, {
        headers: { Origin: config.baseURL, Referer: config.baseURL + '/aurabot/runs' },
        data: { op: 'stop', id: monitor.id, revision: Number(db('revision')) },
      });
      assert.equal(response.status(), 200);
    }
  }
}
