import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

export function observations({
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
}) {
  async function watch(restart = false, revoke = false, limit = false) {
    const sales = await login('sales');
    const mark = '关注' + Date.now().toString().slice(-8);
    const cmd = (code, payload) =>
      post(sales, 'meta/commands/execute/crm:' + code, {
        clientRequestId: crypto.randomUUID(),
        payload,
      });
    const ids = [];
    async function add(i) {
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
    await add(0);
    await add(1);
    const page = await list('sales', 'crm_account_common', mark);
    const prompt =
      '请持续关注当前筛选范围。先查哪些客户有单笔预期金额大于20万元的未关闭商机，且最近30天没有有效跟进？未关闭按发现、资格确认、方案提报、商务谈判四个阶段，有效跟进按最近动态中活动日期在近30天的电话或拜访。只核对可见记录。';
    let source;
    await ask(page, 'S11-analysis', prompt, (hit) => {
      assert.deepEqual(hit?.rows, [mark + 0, mark + 1]);
      source = hit.analysisId;
    });
    const endpoint = '/api/ai/aurabot/observations';
    const headers = { Origin: config.baseURL, Referer: config.baseURL + '/aurabot/runs' };
    async function click(target, op) {
      const [res] = await Promise.all([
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
      const json = await res.json();
      console.log(op, res.status(), json.code);
      assert.equal(json.code, '0');
      return json.data;
    }
    const analysis = page.getByTestId('analysis-actions').last();
    await analysis.getByTestId('watch-open').click({ timeout: 10000 });
    await analysis.getByTestId('watch-interval').selectOption('1');
    await analysis.getByTestId('watch-budget').fill(limit ? '80' : '10');
    await capture(page, 'S11-plan');
    const feed = await click(analysis, 'start');
    const job = feed.entries.find((e) => e.kind === 'watch' && e.conditions.includes(mark));
    assert.match(job.id, /^[a-f0-9]{32}$/);
    const db = (field) =>
      read(
        `select ${field} from ab_agent_analysis_monitor where tenant_id=${tenant} and pid='${job.id}'`,
      );
    const count = () =>
      read(
        `select count(*) from mt_crm_activity_common where tenant_id=${tenant} and crm_act_type='task' and crm_act_related_model='crm_account_common' and crm_act_related_id in ('${ids.join("','")}')`,
      );
    const waitCases = async (n) =>
      expect
        .poll(() => db('jsonb_array_length(cases)'), { timeout: 85000, intervals: [1000, 2000] })
        .toBe(String(n));
    await page.context().close();
    await waitCases(2);
    assert.equal(count(), '0');
    if (limit) {
      const invoke = (op) =>
        sales.request.post(endpoint, {
          headers,
          data: { op, id: job.id, revision: Number(db('revision')) },
        });
      try {
        let limited = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          const res = await invoke('check');
          if (res.status() === 429) {
            limited = true;
            break;
          }
          assert.equal(res.status(), 200);
        }
        assert.ok(limited, 'Expected a real sliding-window limit');
        const remaining = Number(db('remaining'));
        assert.equal((await invoke('pause')).status(), 200);
        assert.equal((await invoke('resume')).status(), 200);
        const revision = db('revision');
        const retry = db('due_at');
        await expect.poll(() => db('due_at'), { timeout: 18000 }).not.toBe(retry);
        assert.equal(db('revision'), revision);
        assert.equal(Number(db('remaining')), remaining);
        console.log('429 and worker retry; unchanged budget', remaining);
        await expect
          .poll(() => Number(db('remaining')), { timeout: 90000, intervals: [1500] })
          .toBe(remaining - 1);
        assert.equal(db('state'), 'active');
        assert.equal(count(), '0');
        await waitCases(2);
        writeFileSync(
          output + '/rate-proof.json',
          JSON.stringify({
            job: job.id,
            remaining,
            after: db('remaining'),
            revision,
            afterRevision: db('revision'),
          }),
        );
      } finally {
        assert.equal((await invoke('stop')).status(), 200);
      }
      return;
    }
    const viewer = await login('viewer');
    const other = await viewer.request.post(endpoint, { headers, data: { op: 'list' } });
    assert.ok(!JSON.stringify(await other.json()).includes(mark));
    const denied = await viewer.request.post(endpoint, {
      headers,
      data: { op: 'stop', id: job.id, revision: Number(db('revision')) },
    });
    assert.equal(denied.status(), 403);
    const replay = await sales.request.post(endpoint, {
      headers,
      data: { op: 'start', id: source, minutes: 1, checks: 10 },
    });
    assert.equal(replay.status(), 403);
    const desk = sales.getByTestId('watch-desk');
    const row = desk.getByTestId('observation-watch').filter({ hasText: mark });
    await list('sales', 'crm_account_common', mark, sales);
    await sales.getByTestId('ai-panel-toggle').click();
    await expect(sales.getByTestId('watch-alert')).toBeVisible({ timeout: 15000 });
    await capture(sales, 'S11-alert');
    await sales.getByTestId('watch-alert').click();
    await sales.waitForURL('**/aurabot/runs');
    await expect(row.getByTestId('watch-case')).toHaveCount(2);
    await capture(sales, 'S11-found');
    await click(row, 'pause');
    await expect(row).toContainText('已暂停');
    assert.equal(db('due_at is null'), 't');
    if (!restart) await add(2);
    await click(row, 'resume');
    if (restart) {
      await expect.poll(() => db('remaining'), { timeout: 20000 }).toBe('8');
      await add(2);
      await sales.goto('/home');
    }
    await waitCases(3);
    if (restart) {
      assert.equal(db('remaining'), '7');
      await sales.goto('/aurabot/runs');
    }
    await click(desk, 'list');
    await expect(row.getByTestId('watch-case')).toHaveCount(3);
    await click(row, 'review');
    const preview = await button(sales, 'preview');
    assert.deepEqual(
      preview.rows.map((r) => r.status),
      ['ready', 'ready', 'ready'],
    );
    await row.getByTestId('analysis-line').last().getByRole('checkbox').uncheck();
    const confirmed = await button(sales, 'confirm', 'S11-confirm');
    assert.deepEqual(
      confirmed.rows.map((r) => r.status),
      ['pending', 'pending', 'excluded'],
    );
    assert.equal(count(), '0');
    if (revoke) {
      assert.equal(config.isolatedSyntheticData, true);
      const admin = await login('admin');
      const role = read(`select pid from ab_role where tenant_id=${tenant} and code='crm_sales'`);
      const permission = read(
        `select p.pid from ab_permission p join ab_command_definition d on d.tenant_id=p.tenant_id and d.execution_config->'permissions'=jsonb_build_array(p.code) where d.tenant_id=${tenant} and d.code='crm:create_activity' and d.is_current and not d.deleted_flag`,
      );
      const url = '/api/roles/' + role + '/permissions';
      const grants = async () => (await (await admin.request.get(url)).json()).data;
      const save = async (data) =>
        assert.equal((await (await admin.request.post(url, { data, headers })).json()).code, '0');
      const before = await grants();
      assert.ok(before.includes(permission));
      try {
        await save(before.filter((p) => p !== permission));
        assert.ok(!(await grants()).includes(permission));
        const panel = sales.getByTestId('analysis-panel').last();
        const rejected = sales.waitForResponse(
          (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
        );
        await panel.getByTestId('analysis-background').click();
        assert.equal((await rejected).status(), 403);
        await capture(sales, 'S15-denied');
        assert.equal(count(), '0');
        await expect.poll(() => db('state'), { timeout: 80000, intervals: [2000] }).toBe('blocked');
        assert.equal(db('due_at is null'), 't');
      } finally {
        const current = await grants();
        if (!current.includes(permission)) await save([...current, permission]);
        assert.deepEqual((await grants()).sort(), before.sort());
      }
      await admin.context().close();
      await sales.context().close();
      const restored = await login('sales');
      await restored.goto('/aurabot/runs');
      const reopened = restored.getByTestId('watch-desk');
      const blocked = reopened.getByTestId('observation-watch').filter({ hasText: mark });
      await expect(blocked).toContainText('需核对权限或范围');
      await capture(restored, 'S15-blocked');
      const stopped = await click(blocked, 'stop');
      assert.equal(stopped.entries.find((e) => e.parent === job.id).state, 'cancelled');
      assert.equal(
        read(
          `select a.state from ab_agent_analysis_action a join ab_agent_analysis_monitor m on a.analysis_id=m.pid where m.parent_pid='${job.id}'`,
        ),
        'cancelled',
      );
      assert.equal(count(), '0');
      const once = await restored.request.post(endpoint, {
        headers,
        data: { op: 'start', id: source, minutes: 1, checks: 1 },
      });
      const last = (await once.json()).data.entries.find(
        (e) => e.state === 'active' && e.conditions.includes(mark),
      );
      await expect
        .poll(
          () =>
            read(
              `select state from ab_agent_analysis_monitor where pid='${last.id}' and due_at is null`,
            ),
          { timeout: 20000 },
        )
        .toBe('exhausted');
      const again = await restored.request.post(endpoint, {
        headers,
        data: { op: 'check', id: last.id, revision: last.revision + 1 },
      });
      assert.equal(again.status(), 403);
      assert.equal(count(), '0');
      await click(reopened, 'list');
      await capture(restored, 'S15-budget');
      return;
    }
    const queued = await button(sales, 'background');
    assert.equal(queued.state, 'queued');
    await sales.context().close();
    if (restart) {
      await expect.poll(count, { timeout: 20000, intervals: [200] }).toBe('1');
      const checkpoint = () =>
        read(
          `select a.state,a.revision,jsonb_path_query_array(a.detail,'$.lines[*].status') from ab_agent_analysis_action a join ab_agent_analysis_monitor m on m.pid=a.analysis_id where m.parent_pid='${job.id}'`,
        );
      const before = checkpoint();
      assert.match(before, /^queued[|]\d+[|]\["success", "pending", "excluded"\]$/);
      writeFileSync(output + '/before-recovery.txt', before);
      await waitForRestart(viewer);
      await expect.poll(count, { timeout: 60000, intervals: [1000] }).toBe('2');
    } else await expect.poll(() => count(), { timeout: 40000, intervals: [1000] }).toBe('2');
    const perCustomer = ids.map((pid) =>
      Number(
        read(
          `select count(*) from mt_crm_activity_common where tenant_id=${tenant} and crm_act_type='task' and crm_act_related_model='crm_account_common' and crm_act_related_id='${pid}'`,
        ),
      ),
    );
    assert.deepEqual(perCustomer, [1, 1, 0]);
    const follow = await login('sales');
    await follow.goto('/aurabot/runs');
    const board = follow.getByTestId('watch-desk');
    const current = board.getByTestId('observation-watch').filter({ hasText: mark });
    await click(current, 'check');
    await expect(current.getByText(/已有待办/)).toHaveCount(2);
    await capture(follow, 'S11-waiting');
    await post(follow, 'meta/commands/execute/crm:create_activity', {
      clientRequestId: crypto.randomUUID(),
      payload: {
        crm_act_subject: mark + '实际电话',
        crm_act_type: 'call',
        crm_act_source: 'manual',
        crm_act_date: new Date().toISOString(),
        crm_act_content: '已回访',
        crm_act_related_model: 'crm_account_common',
        crm_act_related_id: ids[0],
      },
    });
    await click(current, 'check');
    await expect(current.getByText('已核实跟进')).toHaveCount(1);
    await expect(current.getByText(/已有待办/)).toHaveCount(1);
    await expect(current.getByText('建议跟进')).toHaveCount(1);
    await capture(follow, 'S11-resolved');
    const cases = JSON.parse(db('cases::text'));
    assert.deepEqual(
      ids.map((id) => cases.find((c) => c.pid === id).status),
      ['resolved', 'waiting', 'attention'],
    );
    const ended = await click(current, 'stop');
    assert.equal(ended.entries.find((e) => e.id === job.id).state, 'cancelled');
    await expect(current).toHaveCount(0);
    await expect(board.getByText('已停止').first()).toBeVisible();
    assert.equal(db('due_at is null'), 't');
    assert.equal(count(), '2');
    await board.getByTestId('watch-work').click();
    const work = board.getByTestId('observation-work').first();
    await work.getByTestId('analysis-preview').click();
    await expect(work.getByTestId('analysis-line').first()).toContainText(mark);
    await expect(work.getByRole('link')).toHaveCount(2);
    await capture(follow, 'S15-receipt');
    writeFileSync(
      output + '/S11-oracle.json',
      JSON.stringify({ mark, job: job.id, cases, perCustomer, taskCount: count() }),
    );
  }
  return {
    watch,
    watchLimit: () => watch(false, false, true),
    watchRevoke: () => watch(false, true),
    watchRestart: () => watch(true),
  };
}
