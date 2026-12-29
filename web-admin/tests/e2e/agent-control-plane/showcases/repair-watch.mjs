import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

export async function repairWatch({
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
}) {
  const p = config.insightPrefix;
  assert.match(p, /^fix_[a-f0-9]{6}$/);
  const mark = '监测' + Date.now().toString().slice(-8);
  const buyer = await login('buyer');
  const add = (model, values) => insert(buyer, p, model, values);
  const asset = await add('asset', { asset_name: mark + '设备' });
  const other = await add('asset', { asset_name: mark + '对照设备' });
  const job = (index, stage, asset_id = asset, fault = '轴承') =>
    add('job', {
      subject: mark + index,
      asset_id,
      stage,
      fault,
      occurred: read('select current_date'),
    });
  const first = await job(0, 'fixed');
  await job(1, 'working', other);
  await job(2, 'working', asset, '电机');
  const page = await list('buyer', p + '_job', mark);
  await ask(
    page,
    'S12-analysis',
    '请持续关注当前范围。先核对当前列表中哪些维修工单的维修状态为已修复且故障分类是轴承？只返回符合条件的记录。',
    (hit) => assert.deepEqual(hit?.rows, [mark + '0']),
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
  await expect(setup).toContainText('持续关注重复故障');
  await setup.getByTestId('watch-interval').selectOption('1');
  await setup.getByTestId('watch-budget').fill('20');
  await capture(page, 'S12-plan');
  const monitor = (await invoke(setup, 'start')).entries.find((e) => e.conditions.includes(mark));
  assert.match(monitor.id, /^[a-f0-9]{32}$/);
  const db = (field) =>
    read(
      `select ${field} from ab_agent_analysis_monitor where tenant_id=${tenant} and pid='${monitor.id}'`,
    );
  const count = (pid) =>
    read(
      `select count(*) from mt_${p}_review where tenant_id=${tenant} and ${p}_review_job_id='${pid}'`,
    );
  const desk = buyer.getByTestId('watch-desk');
  const row = desk.getByTestId('observation-watch').filter({ hasText: mark });
  const poll = async (field, value, timeout = 20000) =>
    expect.poll(() => db(field), { timeout, intervals: [1000] }).toBe(value);
  await page.context().close();
  try {
    await poll('remaining', '19');
    assert.equal(db('cases::text'), '[]');
    await job(3, 'working');
    await buyer.goto('/aurabot/runs');
    if (process.env.AURA_TIMED_REPAIR === '1') {
      await buyer.goto('/home');
      await poll('remaining', '18', 85000);
      await buyer.goto('/aurabot/runs');
    } else await invoke(row, 'check');
    await expect(row.getByTestId('watch-case')).toHaveCount(1);
    await expect(row).toContainText('建议复检');
    await expect(row).toContainText(mark + '设备');
    await expect(row).toContainText('可见同类工单 2 条');
    await capture(buyer, 'S12-alert');
    const viewer = await login('viewer');
    const headers = { Origin: config.baseURL, Referer: config.baseURL + '/aurabot/runs' };
    const call = (who, data) => who.request.post(endpoint, { headers, data });
    assert.ok(!JSON.stringify(await (await call(viewer, { op: 'list' })).json()).includes(mark));
    assert.equal(
      (
        await call(viewer, { op: 'review', id: monitor.id, revision: Number(db('revision')) })
      ).status(),
      403,
    );
    await invoke(row, 'review');
    const preview = await button(buyer, 'preview', 'S12-preview');
    assert.equal(preview.action, '发起复检');
    assert.equal(count(first), '0');
    await button(buyer, 'confirm');
    await button(buyer, 'background');
    await expect.poll(() => count(first), { timeout: 25000 }).toBe('1');
    await invoke(row, 'check');
    await expect(row).toContainText('已发起，等待复检结果');
    await expect(row.getByTestId('watch-review')).toHaveCount(0);
    await capture(buyer, 'S12-waiting');
    const review = read(
      `select pid from mt_${p}_review where tenant_id=${tenant} and ${p}_review_job_id='${first}'`,
    );
    assert.match(review, /^[0-9A-Z]{26}$/);
    const inspector = await login('admin');
    const result = () =>
      read(`select coalesce(${p}_result,'') from mt_${p}_review where pid='${review}'`);
    const register = async (who, value) => {
      const response = await who.request.post(
        '/api/meta/commands/execute/' + p + ':update_' + p + '_review',
        {
          headers,
          data: {
            targetRecordPid: review,
            clientRequestId: crypto.randomUUID(),
            payload: { [p + '_result']: value },
          },
        },
      );
      const body = await response.json();
      console.log('record review', response.status(), body.code, body.message?.slice(0, 90));
      return body;
    };
    assert.equal(String((await register(buyer, '通过')).code), '403');
    assert.equal(result(), '');
    for (const [value, status] of [
      ['不通过', '复检不通过，请返修'],
      ['通过', '复检通过'],
    ]) {
      await inspector.goto(
        '/p/' +
          p +
          '_review/' +
          review +
          '/edit?commandCode=' +
          encodeURIComponent(p + ':update_' + p + '_review'),
      );
      const input = inspector.locator('input[name="' + p + '_result"]');
      await expect(inspector.locator('input[name="' + p + '_review_name"]')).toHaveValue(
        new RegExp(mark),
        { timeout: 25000 },
      );
      await input.fill(value);
      await capture(inspector, value === '通过' ? 'S12-entry-pass' : 'S12-entry-fail');
      await inspector.getByRole('button', { name: '提交', exact: true }).click();
      await expect.poll(result, { timeout: 12000 }).toBe(value);
      assert.equal(result(), value);
      await invoke(row, 'check');
      await expect(row).toContainText(status);
      await capture(buyer, value === '通过' ? 'S12-pass' : 'S12-fail');
    }
    const next = await job(4, 'fixed');
    await invoke(row, 'check');
    await expect(row).toContainText('复检后新发现同类工单');
    await expect(row.getByTestId('watch-case')).toHaveCount(2);
    await capture(buyer, 'S12-recurrence');
    await invoke(row, 'review');
    const follow = await button(buyer, 'preview');
    assert.deepEqual(
      follow.rows.map((x) => x.label),
      [mark + 4],
    );
    await button(buyer, 'confirm');
    assert.equal((await button(buyer, 'next', 'S12-second')).state, 'finished');
    await invoke(row, 'check');
    await expect(row).toContainText('已发起，等待复检结果');
    await expect(row.getByTestId('watch-review')).toHaveCount(0);
    assert.equal(count(first), '1');
    assert.equal(count(next), '1');
    writeFileSync(
      output + '/S12-proof.json',
      JSON.stringify({
        mark,
        first,
        next,
        review,
        counts: [count(first), count(next)],
        result: result(),
        cases: JSON.parse(db('cases::text')),
      }),
    );
    await capture(buyer, 'S12-summary');
  } finally {
    const response = await buyer.request.post(endpoint, {
      headers: { Origin: config.baseURL, Referer: config.baseURL + '/aurabot/runs' },
      data: { op: 'stop', id: monitor.id, revision: Number(db('revision')) },
    });
    assert.equal(response.status(), 200);
    assert.equal(db('state'), 'cancelled');
  }
}
