import { probeIssuedLinks } from './report-tenant-probe';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  preview,
  seed,
  actor,
  catalogApi,
  command,
  studio,
  project,
  quality,
  publishData,
  consumeData,
  orderEntry,
  entryApi,
  publishEntry,
  portalApi,
  adminApi,
  publishOrderEmbed,
} from './report-dataset-support';

export const checkAnnualFE07DispatchAnAnnualBudgetRemind =
  (annual: boolean): Scenario =>
  async ({ page, request, browser }) => {
    test.setTimeout(150000);
    const { cmd, code: reportCode } = await publishEntry(request, true);
    const year = { ...cmd, period: annual ? '2027' : '2027-09' };
    const grants = [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
      'report.fill.submit',
    ];
    const east = await actor(page, browser, grants, 'all', false);
    const west = await actor(page, browser, grants, 'all', false);
    const limited = await actor(page, browser, [...grants, 'report.fill.review'], 'self', false);
    const create = (model: string, data: Record<string, unknown>) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const code = id();
    const send = (action: string, expected = 0, key?: string) => ({
      ...year,
      action,
      expected,
      id: key,
      requestId: randomUUID(),
    });
    try {
      const parent = await create('org_department', {
        org_dept_code: code,
        org_dept_name: '年度事业部',
      });
      const other = await create('org_department', {
        org_dept_code: code + 'b',
        org_dept_name: '年度事业部',
      });
      let eastDept = '';
      const move = async (pid: string) => {
        const result = await request.put('/api/dynamic/org_department/' + eastDept, {
          data: { org_dept_parent_id: pid },
        });
        expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
      };
      for (const [i, person] of [east, west].entries()) {
        const key = code + i;
        const dept = await create('org_department', {
          org_dept_code: key,
          org_dept_name: i ? '西区' : '东区',
          org_dept_parent_id: parent.pid,
        });
        if (!i) eastDept = dept.pid;
        const position = await create('org_position', {
          org_pos_code: key,
          org_pos_name: key,
          org_pos_level: '1',
          org_pos_dept_id: dept.pid,
        });
        await create('org_employee', {
          org_emp_code: key,
          org_emp_name: i ? '西区填报员' : '东区填报员',
          org_emp_dept_id: dept.pid,
          org_emp_position_id: position.pid,
          org_emp_status: 'active',
          org_emp_type: 'human',
          org_emp_member_id: person.memberPid,
          org_emp_user_id: person.userPid,
        });
      }
      await page.goto('/reports/view/' + cmd.pid);
      const entry = page.getByTestId('report-entry'),
        budget = entry.getByTestId('annual-budget');
      if (annual) await entry.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
      await entry.getByLabel(/填报期间|Entry period/).fill(year.period);
      await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
      await budget.getByLabel(/填报人工号|Employee codes/).fill(code + '0,' + code + '1');
      await budget.getByLabel(/截止日期|Due date/).fill('2027-09-30');
      await budget.getByLabel(/集团控制总额|Group control total/).fill('302');
      const dispatch = page.waitForResponse(
        (r) => r.url().endsWith(entryApi) && r.request().method() === 'POST',
      );
      await budget
        .getByRole('button', {
          name: /下发年度预算|Dispatch budget|下发月度填报|Dispatch monthly entry/,
        })
        .click();
      const response = await dispatch;
      expect(response.status(), await response.text()).toBe(200);
      await expect(budget).toContainText('0 / 2');
      await budget.getByRole('button', { name: /催报未完成任务|Remind outstanding/ }).click();
      await expect(budget).toContainText(/催报次数 1|Reminders 1/);
      const inbox = async (client: APIRequestContext) => {
        const result = await client.get(portalApi + '/entries?kind=mine&query=' + reportCode);
        expect(result.status(), await result.text()).toBe(200);
        return (await result.json()).data.items;
      };
      expect(await inbox(east.page.request)).toMatchObject([
        { state: 'NEW', period: year.period, due: '2027-09-30', reminders: 1 },
      ]);
      await east.page.goto('/report-designer');
      const hub = east.page.getByTestId('report-task-center');
      await hub.locator('summary').click({ timeout: 30000 });
      await hub.getByRole('searchbox').fill(reportCode);
      await hub.getByRole('combobox').selectOption('mine');
      await expect(hub).toContainText('2027-09-30', { timeout: 15000 });
      await hub.screenshot({ path: test.info().outputPath('assigned.png') });
      await hub.getByRole('link', { name: reportCode }).click();
      const assigned = east.page.getByTestId('report-entry');
      await expect(assigned.getByLabel(/按年填报|Annual entry/)).toBeChecked({
        checked: annual,
        timeout: 20000,
      });
      await expect(assigned.getByLabel(/填报期间|Entry period/)).toHaveValue(year.period);
      await expect(assigned.getByRole('button', { name: /提交填报|Submit entry/ })).toBeVisible();
      expect(await inbox(request)).toEqual([]);
      expect((await request.post(entryApi, { data: send('SEAL', 2) })).status()).toBe(409);
      expect((await request.post(entryApi, { data: send('REMIND', 1) })).status()).toBe(409);
      expect((await request.post(entryApi, { data: send('SAVE') })).status()).toBe(403);
      for (const [i, person] of [east, west].entries()) {
        const client = person.page.request;
        const mine = await post(client, entryApi, send('OPEN'));
        expect(mine.budget).toMatchObject({
          assigned: true,
          reminders: i + 1,
          tasks: [],
          totals: [],
        });
        expect((await client.post(entryApi, { data: send('SEAL', 2) })).status()).toBe(403);
        const rows = {
          main: [
            {
              key: 'region',
              values: { e2et_order_remark: code + i, e2et_order_amount: i ? 201.75 : 100.25 },
            },
          ],
        };
        const submit = await post(client, entryApi, { ...send('SUBMIT'), rows });
        const key = submit.current.id;
        if (i === 0) {
          await move(other.pid);
          expect(await inbox(east.page.request)).toEqual([]);
          expect(await inbox(west.page.request)).toMatchObject([
            { state: 'NEW', period: year.period },
          ]);
          expect((await client.post(entryApi, { data: send('OPEN') })).status()).toBe(403);
          expect((await request.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(
            403,
          );
          expect((await request.post(entryApi, { data: send('REMIND', 2) })).status()).toBe(403);
          expect((await post(west.page.request, entryApi, send('OPEN'))).budget).toMatchObject({
            version: 2,
            reminders: 1,
            assigned: true,
          });
          await move(parent.pid);
        }
        const result = await post(request, entryApi, send('APPROVE', 1, key));
        expect(Number(result.budget.totals[0].amount)).toBe(i ? 100.25 : 0);
        const posted = await post(client, entryApi, send('POST', 2, key));
        expect(posted.current.state).toBe('POSTED');
        if (i === 0) {
          await post(request, entryApi, send('REMIND', 2));
          const extend = {
            ...send('EXTEND', 3),
            dispatch: { employees: [], dataset: 'orders', field: 'amount', due: '2027-10-31' },
          };
          const extended = await post(request, entryApi, extend);
          expect(extended.budget.due).toBe('2027-10-31');
          expect(
            (
              await request.post(entryApi, { data: { ...extend, requestId: randomUUID() } })
            ).status(),
          ).toBe(409);
          expect((await post(client, entryApi, send('OPEN'))).budget.reminders).toBe(1);
        }
      }
      await entry.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
      const subtotal = budget.getByRole('row').filter({ hasText: '年度事业部' });
      await expect(subtotal).toHaveCount(3);
      await expect(subtotal.first()).toContainText('2 / 2');
      await expect(subtotal.first()).toContainText('302');
      await expect(budget.getByTestId('budget-control')).toContainText('302');
      await expect(subtotal.filter({ hasText: '东区' })).toContainText('100.25');
      await expect(subtotal.filter({ hasText: '西区' })).toContainText('201.75');
      await move(other.pid);
      expect((await request.post(entryApi, { data: send('SEAL', 4) })).status()).toBe(403);
      expect((await post(request, entryApi, send('OPEN'))).budget).toMatchObject({
        version: 4,
        sealed: false,
      });
      await move(parent.pid);
      await budget
        .getByRole('button', { name: /封存预算|Seal budget|封存月度填报|Seal monthly entry/ })
        .click();
      await expect(budget).toContainText(/已封存|Sealed/);
      await budget.screenshot({ path: test.info().outputPath('sealed.png') });
      expect((await east.page.request.post(entryApi, { data: send('REOPEN', 3) })).status()).toBe(
        409,
      );
      await move(other.pid);
      const frozen = await post(request, entryApi, send('OPEN'));
      await move(parent.pid);
      {
        const denied = await limited.page.request.post(entryApi, { data: send('OPEN') });
        expect(denied.status()).toBe(403);
        expect(await denied.text()).toContain('ENTRY_ROWS');
        expect((await denied.json()).data).toBeFalsy();
      }
      expect(frozen.budget).toMatchObject({ version: 5, sealed: true });
      expect(Number(frozen.budget.totals[0].amount)).toBe(302);
      await entry.getByRole('button', { name: /解锁期间|Unlock period/ }).click();
      await expect(budget).toContainText('v6');
      await post(east.page.request, entryApi, send('REOPEN', 3));
      const revised = await post(request, entryApi, send('OPEN'));
      expect(Number(revised.budget.totals[0].amount)).toBe(201.75);
      expect(Number(revised.archives[0].totals[0].amount)).toBe(302);
      expect((await post(west.page.request, entryApi, send('OPEN'))).archives).toEqual([]);
      await entry.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
      await expect(budget.getByRole('table')).toContainText('201.75');
      const archive = entry.getByTestId('budget-archive');
      await archive.locator('summary').click();
      await expect(archive).toContainText('302');
      await expect(archive).toContainText('100.25');
      expect(revised.history.map((r: { action: string }) => r.action)).toEqual(
        expect.arrayContaining(['DISPATCH', 'REMIND', 'EXTEND', 'SEAL', 'UNLOCK']),
      );
      await expect(archive).toContainText('-100.25');
      const publishRevision = async (expected: number, revision: number, currency?: string) => {
        const changed = orderEntry(reportCode, true);
        changed.title = 'Annual revision ' + revision;
        if (currency) changed.policy.currency = currency;
        const updated = await request.put('/api/report-definitions/' + cmd.pid, {
          data: { revision: revision - 1, title: changed.title, dsl: changed },
        });
        expect(updated.ok(), (await updated.text()).slice(0, 250)).toBeTruthy();
        await post(request, '/api/report-publications/' + cmd.pid, {
          action: 'PUBLISH',
          revision,
          expected,
          role: '*',
        });
        year.generation = expected + 1;
        year.revision = revision;
      };
      await publishRevision(1, 2);
      const distribute = () =>
        post(request, entryApi, {
          ...send('DISPATCH'),
          dispatch: {
            employees: [code + '0'],
            due: '2027-09-30',
            dataset: 'main',
            field: 'e2et_order_amount',
          },
        });
      const next = await distribute();
      expect((await post(limited.page.request, entryApi, send('OPEN'))).archives).toEqual([]);
      expect(next.archives[0]).toMatchObject({ generation: 1, version: 5 });
      expect(Number(next.archives[0].differences[0].delta)).toBe(-302);
      const client = east.page.request;
      const newEntry = await post(client, entryApi, {
        ...send('SUBMIT'),
        rows: {
          main: [
            {
              key: 'next',
              values: { e2et_order_remark: code + 'next', e2et_order_amount: 350.25 },
            },
          ],
        },
      });
      await post(request, entryApi, send('APPROVE', 1, newEntry.current.id));
      const own = await post(client, entryApi, send('POST', 2, newEntry.current.id));
      expect(own.archives).toEqual([]);
      await page.reload();
      if (annual) await entry.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
      await entry.getByLabel(/填报期间|Entry period/).fill(year.period);
      await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
      await archive.locator('summary').click();
      await expect(
        archive.getByRole('row').filter({ hasText: /全部部门|All departments/ }),
      ).toContainText('48.25');
      await expect(archive.getByRole('row').filter({ hasText: '西区' })).toContainText('-201.75');
      await archive.screenshot({ path: test.info().outputPath('generation.png') });
      if (annual) await probeIssuedLinks(page, browser, [{ path: entryApi, data: send('OPEN') }]);
      const otherCurrency = orderEntry(reportCode, true).policy.currency === 'USD' ? 'CNY' : 'USD';
      await publishRevision(2, 3, otherCurrency);
      expect((await distribute()).archives).toEqual([]);
      await post(request, '/api/report-publications/' + cmd.pid, {
        action: 'WITHDRAW',
        expected: 3,
      });
      expect((await client.post(entryApi, { data: send('OPEN') })).ok()).toBeFalsy();
      await publishRevision(4, 4);
      expect((await distribute()).archives).toEqual([]);
    } finally {
      await limited.context.close();
      await east.context.close();
      await west.context.close();
    }
  };

export const checkCL02WaitForBothDeliveriesAndCompensate: Scenario = async ({ request, page }) => {
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const api = '/api/report-schedules/runtime',
    headers = () => ({ 'Idempotency-Key': id() });
  const input = {
    pid,
    revision: 1,
    parameters: {},
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  };
  const plan = { input, format: 'pdf', zone: 'Asia/Shanghai' };
  test.setTimeout(90000);
  const create = async (data: unknown) => {
    const result = await request.post(api, { data, headers: headers() });
    expect(result.status(), (await result.text()).slice(0, 260)).toBe(200);
    return (await result.json()).data;
  };

  const schedules = async () => (await (await request.get(api + '?pid=' + pid)).json()).data;
  const jobs = async () => (await (await request.get('/api/report-runs?pid=' + pid)).json()).data;
  const trigger = async (key: string) =>
    request.post(api + '/' + key + '/compensate', { headers: headers() });
  const daily = { ...plan, cron: '0 0 0 * * *' };
  const first = await create(daily);
  const second = await create({ ...daily, format: 'xlsx' });
  let target: string | undefined;
  try {
    expect(
      (
        await request.post(api, {
          headers: headers(),
          data: { ...daily, upstreams: [first, first] },
        })
      ).status(),
    ).toBe(422);
    await page.goto('/report-designer/' + pid);
    const runtime = page.getByTestId('report-runtime');
    await runtime.locator('summary').click({ timeout: 30000 });
    await runtime.getByLabel(/订阅频率|Frequency/).selectOption('once');
    const group = runtime.getByTestId('schedule-dependencies');
    for (const upstream of [first, second])
      await group.getByLabel(new RegExp(upstream.slice(0, 8))).check();
    const response = page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await runtime.getByRole('button', { name: /^创建订阅$|^Subscribe$/ }).click();
    const res = await response;
    expect(res.status(), await res.text()).toBe(200);
    const child = (await res.json()).data;
    target = child;
    const row = async () => (await schedules()).find((s: { id: string }) => s.id === child);
    expect((await row()).upstreams).toEqual([first, second]);
    expect((await trigger(child)).status()).toBe(409);
    const delivered = async (key: string) =>
      (await jobs()).filter(
        (x: { subscriptionId: string; deliveredAt?: string }) =>
          x.subscriptionId === key && x.deliveredAt,
      ).length;
    expect((await trigger(first)).status()).toBe(200);
    await expect.poll(() => delivered(first), { timeout: 20000 }).toBe(1);
    expect((await trigger(child)).status()).toBe(409);
    expect(await delivered(child)).toBe(0);
    expect((await trigger(second)).status()).toBe(200);
    await expect.poll(() => delivered(second), { timeout: 20000 }).toBe(1);
    await expect.poll(() => delivered(child), { timeout: 20000 }).toBe(1);
    const future = await create({ ...daily, upstreams: [first, second] });
    try {
      const cursor = (await schedules()).find((s: { id: string }) => s.id === future).nextAt;
      expect(new Date(cursor).getTime()).toBeGreaterThan(Date.now());
      expect((await trigger(future)).status()).toBe(200);
      await expect.poll(() => delivered(future), { timeout: 20000 }).toBe(1);
      expect((await schedules()).find((s: { id: string }) => s.id === future).nextAt).toBe(cursor);
    } finally {
      await request.delete(api + '/' + future);
    }
  } finally {
    for (const key of [target, second, first]) if (key) await request.delete(api + '/' + key);
  }
};

export const checkCL03RecoverAnOverdueScheduleWithBounded: Scenario = async ({ request }) => {
  test.setTimeout(90000);
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const api = '/api/report-schedules/runtime';
  const hour = (new Date().getUTCHours() + 12) % 24;
  const input = {
    pid,
    revision: 1,
    parameters: {},
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  };
  const data = {
    input,
    format: 'pdf',
    zone: 'UTC',
    catchUp: true,
    cron: '0 0 ' + hour + ' * * *',
  };
  const saved = await request.post(api, { headers: { 'Idempotency-Key': id() }, data });
  expect(saved.status(), await saved.text()).toBe(200);
  const key = (await saved.json()).data;
  await db.connect();
  try {
    const shifted = await db.query(
      "update ab_report_subscription set next_at=next_at-interval '46 days' where report_pid=$1 and id=$2 returning next_at",
      [pid, key],
    );
    expect(shifted.rowCount).toBe(1);
    const runs = async () => (await (await request.get('/api/report-runs?pid=' + pid)).json()).data;
    await expect
      .poll(
        async () => (await runs()).filter((j: { deliveredAt?: string }) => !!j.deliveredAt).length,
        { timeout: 40000 },
      )
      .toBe(2);
    const jobs = await db.query(
      'select scheduled_at,state from ab_report_job where subscription_id=$1 order by scheduled_at',
      [key],
    );
    expect(jobs.rowCount).toBe(2);
    expect(jobs.rows[0].scheduled_at.getTime()).toBe(shifted.rows[0].next_at.getTime());
    expect(jobs.rows[1].scheduled_at.getTime() - jobs.rows[0].scheduled_at.getTime()).toBe(
      45 * 86400000,
    );
    expect(jobs.rows.map((j) => j.state)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    const schedules = (await (await request.get(api + '?pid=' + pid)).json()).data;
    expect(Date.parse(schedules.find((s: { id: string }) => s.id === key).nextAt)).toBe(
      shifted.rows[0].next_at.getTime() + 46 * 86400000,
    );
  } finally {
    await db.end();
    await request.delete(api + '/' + key);
  }
};

export const checkPhysicalPP11PhysicalOptionsEnforceGrantsMasks =
  (physical: boolean): Scenario =>
  async ({ page, request, browser }) => {
    const user = await actor(
      page,
      browser,
      ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
      'self',
      false,
    );
    try {
      const self = user.page.request,
        marker = id(),
        code = id(),
        doc = load('charts.cellgrid');
      async function add(client: APIRequestContext, key: string, label: string) {
        await post(client, '/api/dynamic/e2et_order/create', {
          e2et_order_title: marker,
          e2et_order_remark: label,
          e2et_order_desc: key,
          e2et_order_amount: 1,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
      }
      await add(request, 'PrivateChannel', 'Hidden');
      for (let i = 0; i < 23; i++) await add(self, 'Store' + String(i).padStart(2, '0'), '门店');
      const ds = doc.datasets[0];
      if (physical) {
        for (let i = 0; i < 12; i++) await add(self, 'Store' + String(i).padStart(2, '0'), '门店');
      } else {
        await post(request, '/api/meta/named-queries', {
          code,
          title: code,
          status: 'published',
          resourceCode: 'e2et_order',
          actionCode: 'read',
          fromSql:
            "SELECT pid,e2et_order_title,e2et_order_remark,e2et_order_amount,e2et_order_desc FROM mt_e2et_order CROSS JOIN generate_series(1,4) AS copies(i) WHERE e2et_order_title = '" +
            marker +
            "'",
          fields: ds.fields.map((f: { id: string; type: string }) => ({
            fieldCode: f.id,
            columnExpr: f.id,
            dataType: f.type === 'decimal' ? 'number' : 'string',
            sortable: true,
            operators: ['eq'],
          })),
        });
        ds.source = { kind: 'namedQuery', queryCode: code, args: [] };
      }
      ds.filters[0].value.value = marker;
      doc.execution = { ...load('reconciliation.cellgrid').execution, maxStored: 30 };
      doc.parameters.push({
        id: 'shops',
        kind: 'text',
        input: 'user',
        required: false,
        label: '门店',
      });
      doc.panel.controls.push({
        parameter: 'shops',
        widget: 'lookup',
        span: 1,
        lookup: {
          dataset: 'main',
          valueField: 'e2et_order_desc',
          labelField: 'e2et_order_remark',
        },
      });
      const { pid } = await save(request, id(), doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      const endpoint = '/api/report-library/options';
      const report = { pid, revision: 1, publication: 1 };
      const query = { parameter: 'shops', parents: [], search: '', page: 0 };
      const first = await post(self, endpoint, { report, query });
      expect(first.rows.map((r: { value: string }) => r.value)).toEqual(
        Array.from({ length: 20 }, (_, i) => 'Store' + String(i).padStart(2, '0')),
      );
      expect(first.more).toBe(true);
      const after = { value: 'Store19', label: '门店' };
      await add(self, 'Earlier', 'Before');
      const next = await post(self, endpoint, { report, query: { ...query, page: 1, after } });
      expect(next.rows.map((r: { value: string }) => r.value)).toEqual([
        'Store20',
        'Store21',
        'Store22',
      ]);
      expect(next.more).toBe(false);
      const search = async (client: APIRequestContext, term: string) =>
        (await post(client, endpoint, { report, query: { ...query, search: term } })).rows;
      expect(await search(self, 'privatechannel')).toEqual([]);
      expect(await search(request, 'privatechannel')).toMatchObject([{ value: 'PrivateChannel' }]);
      expect(await search(self, '门店 STORE21')).toMatchObject([{ value: 'Store21' }]);
      await user.page.goto('/reports/view/' + pid);
      const picker = user.page.getByTestId('global-panel').getByTestId('option-picker');
      await expect(picker.getByRole('radio')).toHaveCount(20, { timeout: 20000 });
      await picker.getByRole('button', { name: /下一页|Next/ }).click();
      await expect(picker.getByRole('radio')).toHaveCount(4);
      await picker.getByRole('searchbox').fill('store22');
      await expect(picker.getByRole('radio')).toHaveCount(1);
      await picker.getByRole('radio').check();
      await expect(picker.getByRole('radio')).toBeChecked();
      await picker.screenshot({
        path: test.info().outputPath(physical ? 'PP11.png' : 'PP09.png'),
      });
      if (physical) {
        const path = '/api/field-mask/config',
          modelCode = 'e2et_order',
          fieldCode = 'e2et_order_remark';
        const configs = async () =>
          (await (await request.get(path + '?modelCode=' + modelCode)).json()).data.filter(
            (r: { fieldCode: string }) => r.fieldCode === fieldCode,
          );
        expect(await configs()).toEqual([]);
        const mask = await post(request, path, {
          modelCode,
          fieldCode,
          maskType: 'FULL',
          enabled: true,
          applyToList: true,
          applyToDetail: true,
          applyToExport: true,
          replacementChar: '*',
        });
        try {
          expect(await search(self, '门店')).toEqual([]);
          expect(await search(self, '** store22')).toMatchObject([
            { value: 'Store22', label: '**' },
          ]);
          expect(await search(self, 'privatechannel')).toEqual([]);
          await picker.getByRole('searchbox').fill('** store22');
          await expect(picker.getByRole('radio', { name: '**', exact: true })).toBeVisible();
        } finally {
          expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
          expect(await configs()).toEqual([]);
        }
        expect(await search(self, '门店 store22')).toMatchObject([
          { value: 'Store22', label: '门店' },
        ]);
      }
      await add(self, 'Store00', 'Conflicting');
      const ambiguous = await self.post(endpoint, {
        data: { report, query: { ...query, page: 1, after } },
      });
      expect(await ambiguous.text()).toContain('LOOKUP_AMBIGUOUS');
      await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
      expect((await self.post(endpoint, { data: { report, query } })).status()).toBe(403);
    } finally {
      await user.context.close();
    }
  };

export const checkDS07AllocateTwoPaymentsByDistinctBridge: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1640, height: 1350 });
  const code = id();
  for (const owner of ['A', 'B', 'C'])
    await post(request, '/api/dynamic/e2et_customer/create', {
      e2et_cust_code: code + owner,
      e2et_cust_name: code,
      e2et_cust_region: 'north',
    });
  for (const [index, [kind, owner, amount]] of (
    [
      ['bridge', 'A', 1],
      ['bridge', 'A', 1],
      ['bridge', 'B', 3],
      ['bridge', 'C', 0],
      ['payments', 'one', 100.01],
      ['payments', 'two', 0.02],
    ] as const
  ).entries()) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code + kind,
      e2et_order_remark: code + owner,
      e2et_order_desc: code + index,
      e2et_order_amount: amount,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
  }
  await studio(page, code);
  await project(
    page,
    'buyers',
    'e2et_customer',
    ['e2et_cust_code', 'e2et_cust_name'],
    ['e2et_cust_code'],
    'e2et_cust_name',
    code,
  );
  const fields = [
    'e2et_order_title',
    'e2et_order_remark',
    'e2et_order_status',
    'e2et_order_amount',
  ];
  await project(
    page,
    'bridge',
    'e2et_order',
    [...fields, 'e2et_order_desc'],
    ['e2et_order_remark', 'e2et_order_desc', 'e2et_order_status'],
    'e2et_order_title',
    code + 'bridge',
  );
  await page
    .getByTestId('port-buyers-e2et_cust_code')
    .dragTo(page.getByTestId('port-bridge-e2et_order_remark'));
  await command(page, /设置汇总|Set aggregate/).click();
  await project(
    page,
    'payments',
    'e2et_order',
    fields,
    ['e2et_order_remark', 'e2et_order_status'],
    'e2et_order_title',
    code + 'payments',
  );
  await page
    .getByTestId('port-bridge-e2et_order_status')
    .dragTo(page.getByTestId('port-payments-e2et_order_status'));
  await command(page, /设置汇总|Set aggregate/)
    .last()
    .click();
  await command(page, /自动布局|Arrange/).click();
  expect((await quality(page)).issues).toContain('MASTER_DUPLICATE');
  const weight = page.getByLabel(/桥表分摊权重|Bridge weight/).last();
  await weight.selectOption('e2et_order_amount');
  const result = await quality(page);
  expect(result.issues).toEqual([]);
  expect(result.quality.at(-1).cardinality).toBe('N:N');
  const metric = result.plan.at(-1).outputs[0];
  const actual = result.sample
    .map((r: Record<string, number>) => [r.e2et_cust_code, Math.round(r[metric] * 100)])
    .sort();
  expect(actual).toEqual([
    [code + 'A', 2501],
    [code + 'B', 7502],
    [code + 'C', 0],
  ]);
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const sql = await db.query(
        `WITH owners AS (
 SELECT DISTINCT e2et_order_remark AS buyer,e2et_order_amount AS weight FROM mt_e2et_order WHERE e2et_order_title=$1
 ), quotas AS (
 SELECT buyer,e2et_order_remark AS payment,e2et_order_amount*100 AS cents,
 e2et_order_amount*100*weight/sum(weight) OVER (PARTITION BY e2et_order_remark) AS quota
 FROM owners CROSS JOIN mt_e2et_order WHERE e2et_order_title=$2
 ), ranked AS (
 SELECT buyer,floor(quota) AS whole,cents-sum(floor(quota)) OVER (PARTITION BY payment) AS residual,
 row_number() OVER (PARTITION BY payment ORDER BY quota-floor(quota) DESC,buyer) AS priority FROM quotas
 ) SELECT buyer,sum(whole+CASE WHEN priority<=residual THEN 1 ELSE 0 END)::int AS amount FROM ranked GROUP BY buyer ORDER BY buyer`,
        [code + 'bridge', code + 'payments'],
      );
      expect(sql.rows.map((r) => [r.buyer, r.amount])).toEqual(actual);
    } finally {
      await db.end();
    }
  }
  await expect(page.getByTestId('execution-plan')).toContainText(/加权分摊|allocate by weight/);
  const lineage = page.getByTestId('measure-lineage');
  await lineage.locator('summary').click();
  await expect(lineage).toContainText(/按权重分摊：bridge|Weighted by bridge/);
  await page.getByTestId('quality').screenshot({ path: test.info().outputPath('DS07-plan.png') });
  await publishData(page, 1);
  const saved = (await (await request.get(catalogApi + '/' + code + '/1')).json()).data;
  // F05: trace the allocated buyer amount, but never turn a bridge into a unique task.
  const followPath = '/api/report-portal/follow-up';
  const dataset = {
    id: 'buyers',
    source: { kind: 'shared', code, version: 1 },
    fields: result.fields,
    grain: result.grain,
    orderBy: [],
    filters: [
      {
        field: 'e2et_cust_code',
        operator: 'eq',
        value: { kind: 'literal', value: code + 'A' },
        missing: 'reject',
      },
    ],
    _trace: { field: metric, op: 'sum' },
  };
  const contributions = await post(request, followPath, { dataset, action: 'LIST', page: 1 });
  expect(contributions.length).toBeGreaterThanOrEqual(3);
  for (const row of contributions) {
    expect(row).toMatchObject({ _readOnly: true, _total: '25.01' });
    expect(row).not.toHaveProperty('pid');
  }
  expect(contributions).toContainEqual(expect.objectContaining({ _source: 3, _impact: '25' }));
  expect(
    (
      await request.post(followPath, {
        data: { dataset, action: 'CREATE', page: 1, pid: 'forged' },
      })
    ).status(),
  ).toBe(422);

  expect(saved.joins.at(-1)).toMatchObject({
    weightField: 'e2et_order_amount',
    splitEqually: false,
  });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const sealed = page.getByTestId('sealed-preview');
    for (const value of ['25.01', '75.02']) await expect(sealed).toContainText(value);
    const totals = (await post(request, preview(pid), {})).totals;
    expect(Object.values(totals)).toContain(100.03);
    await sealed.screenshot({
      path: test.info().outputPath(grid ? 'DS07-grid.png' : 'DS07-block.png'),
    });
  }

  // Revalidate an already published recipe against changed source rows.
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code + 'bridge',
    e2et_order_remark: code + 'A',
    e2et_order_desc: code + 'conflict',
    e2et_order_amount: 8,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
    e2et_order_urgent: false,
  });
  const denied = await request.post(catalogApi, {
    data: { code, action: 'PUBLISH', expected: 1, recipe: saved },
  });
  expect(denied.status()).toBe(422);
  expect(await denied.text()).toContain('BRIDGE_WEIGHT_CONFLICT');
  const history = (await (await request.get(catalogApi + '?code=' + code)).json()).data;
  expect(history.map((entry: { revision: number }) => entry.revision)).toEqual([1]);
};

export const checkEM02BindAPublishedReportOnOrder: Scenario = async (
  { request, page },
  testInfo,
) => {
  const { pid, second, records } = await publishOrderEmbed(request);
  const block = {
    id: 'sales',
    blockType: 'report-embed',
    props: { reportPid: pid, bindings: { recordKey: 'e2et_order_title' } },
  };
  const frame = page.getByTestId('record-report-sales');
  const run = async (expected: string) => {
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    await expect(frame.getByTestId('sealed-preview')).toContainText(expected, { timeout: 20000 });
  };
  for (const kind of ['detail', 'form']) {
    const key = 'e2et_order_' + kind;
    const response = await request.get('/api/pages/key/' + key);
    expect(response.status()).toBe(200);
    const { data: snap } = await response.json();
    const change = async (blocks: unknown[]) => {
      const { pageKey, name, title, modelCode, layout, extension } = snap;
      const res = await request.put('/api/pages/' + snap.pid, {
        data: { pageKey, name, title, modelCode, kind, layout, extension, blocks },
      });
      expect(res.status(), (await res.text()).slice(0, 220)).toBe(200);
    };
    try {
      await change([...snap.blocks, block]);
      await page.goto(
        '/p/e2et_order/' + (kind === 'detail' ? 'view' : 'edit') + '/' + records[0].pid,
      );
      await run('South');
      await frame.screenshot({ path: testInfo.outputPath(kind + '.png') });
      if (kind === 'detail') {
        await page.goto('/p/e2et_order/view/' + records[1].pid);
      } else {
        const input = page.getByTestId('form-field-e2et_order_title').locator('input');
        await input.fill('');
        await expect(frame).toHaveCount(0);
        await input.fill(second);
      }
      await run('North');
      await expect(frame.getByTestId('sealed-preview')).not.toContainText('South');
      if (kind === 'form') {
        await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
        await page.bringToFront();
        await expect(frame.getByRole('alert')).toContainText(/报表暂不可用|Report unavailable/, {
          timeout: 24000,
        });
        await expect(frame.getByTestId('sealed-preview')).toHaveCount(0);
        await expect(frame.getByRole('button', { name: /重试|Retry/ })).toBeVisible();
      }
    } finally {
      await change(snap.blocks);
      const restored = await request.get('/api/pages/key/' + key);
      expect((await restored.json()).data.blocks).toEqual(snap.blocks);
    }
  }
};

export const checkEM03DragARelatedReportOntoThe: Scenario = async ({ page, request }, testInfo) => {
  const { pid, first, records } = await publishOrderEmbed(request);
  const key = 'e2et_order_form';
  const read = async () => (await (await request.get('/api/pages/key/' + key)).json()).data;
  const snap = await read();
  const designer = '/page-designer/' + snap.pid;
  await page.setViewportSize({ width: 1580, height: 990 });
  await page.goto(designer);
  await page.getByTestId('designer-tab-blocks').click({ timeout: 25000 });
  const source = page.getByTestId('block-palette-item-report-embed');
  await source.scrollIntoViewIfNeeded();
  const target = page.getByTestId('sortable-block').first();
  const dest = await target.boundingBox();
  if (!dest) throw Error('Missing canvas target');
  try {
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(dest.x + 48, dest.y + 20, { steps: 24 });
    await page.mouse.move(dest.x + 76, dest.y + 20, { steps: 6 });
    await page.mouse.up();
    const inspector = page.getByTestId('report-bindings');
    await expect(inspector).toBeVisible({ timeout: 10000 });
    await page.getByTestId('toolbar-save').click();
    await expect(page.getByText('请先配置关联报表并应用关联')).toBeVisible();
    await expect(page.getByTestId('toolbar-save')).toBeEnabled();
    expect((await read()).blocks).toEqual(snap.blocks);
    await inspector.getByRole('searchbox').fill(first);
    await page.getByTestId('related-report').selectOption(pid, { timeout: 20000 });
    const input = page.getByTestId('report-input-recordKey');
    await expect(input).toBeVisible({ timeout: 15000 });
    await expect(inspector.getByLabel('记录', { exact: false })).toHaveCount(1);
    await expect(page.getByTestId('apply-report')).toBeDisabled();
    await input.selectOption('e2et_order_title');
    await inspector.screenshot({ path: testInfo.outputPath('bindings.png') });
    await page.getByTestId('apply-report').click();
    const saved = page.waitForResponse(
      (r) => r.url().includes('/api/pages/' + snap.pid) && r.request().method() === 'PUT',
      { timeout: 12000 },
    );
    await page.getByTestId('toolbar-save').click();
    expect((await saved).status()).toBe(200);
    const stored = (await read()).blocks.find(
      (b: { blockType: string }) => b.blockType === 'report-embed',
    );
    expect(stored).toMatchObject({
      props: { reportPid: pid, bindings: { recordKey: 'e2et_order_title' } },
    });
    await page.reload();
    await page
      .locator('[data-block-id="' + stored.id + '"][data-testid=sortable-block]')
      .click({ timeout: 20000 });
    await expect(input).toHaveValue('e2et_order_title', { timeout: 20000 });
    await page.goto('/p/e2et_order/edit/' + records[0].pid);
    const frame = page.getByTestId('record-report-' + stored.id);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    await expect(frame.getByTestId('sealed-preview')).toContainText('South', { timeout: 20000 });
  } finally {
    const { pageKey, name, title, modelCode, layout, extension, blocks } = snap;
    const res = await request.put('/api/pages/' + snap.pid, {
      data: { pageKey, name, title, modelCode, kind: 'form', layout, extension, blocks },
    });
    expect(res.status()).toBe(200);
    expect((await read()).blocks).toEqual(blocks);
  }
};

export const checkEM04MapOrderKeysAndADate: Scenario = async ({ page, request }, testInfo) => {
  const first = id(),
    second = id(),
    doc = orderEntry(first);
  delete doc.fill;
  doc.parameters = [
    { id: 'keys', kind: 'text', multiple: true, input: 'route', required: true, label: '关联订单' },
    { id: 'period', kind: 'dateRange', input: 'route', required: true, label: '订单期间' },
  ];
  const ds = doc.datasets[0];
  ds.fields.push({ id: 'e2et_order_date', type: 'date', label: '订单日期', nullable: true });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'in',
      value: { kind: 'param', param: 'keys' },
      missing: 'reject',
    },
    {
      field: 'e2et_order_date',
      operator: 'between',
      value: { kind: 'param', param: 'period' },
      missing: 'reject',
    },
  ];
  const records = [];
  for (const [key, area, date] of [
    [first, 'East', '2026-10-01'],
    [second, 'West', '2026-10-01'],
    [second, 'Outside', '2026-10-02'],
    [id(), 'Unrelated', '2026-10-01'],
  ]) {
    records.push(
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key,
        e2et_order_desc: second,
        e2et_order_remark: area,
        e2et_order_date: date,
        e2et_order_amount: 24,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      }),
    );
  }
  const { pid } = await save(request, first, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const read = async () =>
    (await (await request.get('/api/pages/key/e2et_order_form')).json()).data;
  const snap = await read();
  await page.setViewportSize({ width: 1580, height: 990 });
  await page.goto('/unified-designer?pageId=' + snap.pid);
  await page.getByTestId('resource-tab-blocks').click({ timeout: 30000 });
  await page.getByTestId('palette-add-report-embed').click({ timeout: 10000 });
  const inspector = page.getByTestId('report-bindings');
  await inspector.getByRole('searchbox').fill(first, { timeout: 12000 });
  await page.getByTestId('related-report').selectOption(pid, { timeout: 20000 });
  const source = (key: string) => page.getByTestId('report-input-' + key);
  await source('keys-0').selectOption('e2et_order_title', { timeout: 12000 });
  await inspector.getByRole('button', { name: /添加来源字段|Add source field/ }).click();
  await source('keys-1').selectOption('e2et_order_desc');
  await source('period-start').selectOption('e2et_order_date');
  await expect(page.getByTestId('apply-report')).toBeDisabled();
  await source('period-end').selectOption('e2et_order_date');
  await inspector.screenshot({ path: testInfo.outputPath('range.png') });
  await page.getByTestId('apply-report').click();
  try {
    const saved = page.waitForResponse(
      (r) => r.url().includes('/api/pages/' + snap.pid) && r.request().method() === 'PUT',
      { timeout: 15000 },
    );
    await page.getByTestId('designer-save').click();
    expect((await saved).status()).toBe(200);
    const stored = (await read()).blocks.find(
      (b: { blockType: string }) => b.blockType === 'report-embed',
    );
    expect(stored).toMatchObject({
      props: {
        reportPid: pid,
        bindings: {
          keys: ['e2et_order_title', 'e2et_order_desc'],
          period: { start: 'e2et_order_date', end: 'e2et_order_date' },
        },
      },
    });
    await page.reload();
    await page.getByTestId('canvas-block-' + stored.id).click({ timeout: 20000 });
    await expect(source('keys-1')).toHaveValue('e2et_order_desc', { timeout: 15000 });
    await expect(source('period-end')).toHaveValue('e2et_order_date');
    await page.goto('/p/e2et_order/edit/' + records[0].pid);
    const frame = page.getByTestId('record-report-' + stored.id);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    const result = frame.getByTestId('sealed-preview');
    await expect(result).toContainText('East', { timeout: 20000 });
    await expect(result).toContainText('West');
    await expect(result).not.toContainText(/Outside|Unrelated/);
    const description = page
      .getByTestId('form-field-e2et_order_desc')
      .locator('textarea,input')
      .first();
    await description.fill('');
    await expect(frame).toHaveCount(0);
    await description.fill(first);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 20000 });
    await expect(result).toContainText('East', { timeout: 20000 });
    await expect(result).not.toContainText(/West|Outside|Unrelated/);
  } finally {
    const { pageKey, name, title, modelCode, layout, extension, blocks } = snap;
    const res = await request.put('/api/pages/' + snap.pid, {
      data: { pageKey, name, title, modelCode, kind: 'form', layout, extension, blocks },
    });
    expect(res.status()).toBe(200);
    expect((await read()).blocks).toEqual(blocks);
  }
};

export const checkPO07WorkbenchOpensPublishedReportsAndTasks: Scenario = async (
  { page, request },
  testInfo,
) => {
  const { cmd, code } = await publishEntry(request);
  const { pid } = cmd;
  const folder = code + '/East';
  await post(request, adminApi, { action: 'MOVE', pid, folder, revision: 0 });
  await page.goto('/report-designer');
  await page
    .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
    .fill(code, { timeout: 30000 });
  const card = page.getByTestId('portal-' + pid);
  await card.getByRole('button', { name: /收藏报表|Favorite report/ }).click({ timeout: 20000 });
  await expect(card.getByRole('button', { name: /取消收藏|Unfavorite/ })).toBeVisible();
  const shelf = page.getByTestId('workbench-reports');
  const open = async () => {
    await page.goto('/home');
    await shelf.getByRole('button', { name: /我的报表|My reports/ }).click({ timeout: 25000 });
    await shelf.getByRole('searchbox').fill(code);
  };
  await open();
  const link = shelf.getByRole('link', { name: new RegExp(code) });
  await expect(link).toContainText(folder, { timeout: 15000 });
  await shelf.screenshot({ path: testInfo.outputPath('shelf.png') });
  const visit = page.waitForResponse(
    (r) => r.url().endsWith(portalApi) && r.request().method() === 'POST',
    { timeout: 20000 },
  );
  await link.click();
  expect((await visit).ok()).toBeTruthy();
  await expect(page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
  await open();
  await shelf
    .getByRole('button', { name: new RegExp('(取消收藏|Unfavorite) ' + code) })
    .click({ timeout: 15000 });
  await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/);
  await shelf.getByRole('button', { name: /最近访问|Recently viewed/ }).click();
  await expect(link).toBeVisible();
  await shelf.getByRole('link', { name: /报表目录|Report library/ }).click();
  await page
    .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
    .fill(code, { timeout: 20000 });
  await expect(card.getByRole('button', { name: /收藏报表|Favorite report/ })).toBeVisible({
    timeout: 15000,
  });
  await open();
  await shelf.getByRole('link', { name: /报表任务|Report tasks/ }).click();
  await expect(page.getByTestId('report-task-center')).toHaveAttribute('open', '', {
    timeout: 20000,
  });
  await expect(page.getByTestId('report-task-center').getByRole('searchbox')).toBeVisible();
  await open();
  await shelf.getByRole('button', { name: /最近访问|Recently viewed/ }).click();
  await expect(link).toBeVisible({ timeout: 15000 });
  await shelf.getByRole('button', { name: new RegExp('^(收藏|Favorite) ' + code) }).click();
  await expect(
    shelf.getByRole('button', { name: new RegExp('(取消收藏|Unfavorite) ' + code) }),
  ).toBeVisible({ timeout: 15000 });
  expect((await (await request.get(portalApi)).json()).data).toContainEqual(
    expect.objectContaining({ pid, title: code, favorite: true, folder }),
  );
  await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
  await shelf.getByRole('button', { name: /刷新报表|Refresh reports/ }).click();
  await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/, { timeout: 15000 });
  await expect(link).toHaveCount(0);
};

export const checkPO08ManageALiveExportQueueWith: Scenario = async (
  { page, request, browser },
  testInfo,
) => {
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  const { pid, first } = await publishOrderEmbed(request);
  const run = await request.post('/api/report-runs', {
    headers: { 'Idempotency-Key': id() },
    data: {
      pid,
      revision: 1,
      publication: 1,
      parameters: { recordKey: first },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    },
    timeout: 25000,
  });
  expect(run.ok(), (await run.text()).slice(0, 160)).toBeTruthy();
  const { runId } = (await run.json()).data;
  const job = async (key: string) =>
    (await (await request.get('/api/report-jobs/' + key)).json()).data;
  await expect.poll(async () => (await job(runId)).state, { timeout: 20000 }).toBe('SUCCEEDED');
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const api = '/api/report-operations/jobs';
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  await db.connect();
  try {
    // Bind delayed export fixtures to a real sealed run so the worker cannot claim before selection.
    for (const [index, key] of ids.entries()) {
      const added = await db.query(
        `insert into ab_report_job(tenant_id,id,run_id,format,request_key,state,ready_at,fence,failure)
 select tenant_id,$1,id,'pdf',$2,$3,now()+interval '10 minutes',$4,$5 from ab_report_run where id=$6 and report_pid=$7`,
        [
          key,
          'e_' + key,
          index === 2 ? 'WAIT_RETRY' : 'QUEUED',
          index === 2 ? 1 : 0,
          index === 2 ? 'TRANSIENT' : null,
          runId,
          pid,
        ],
      );
      expect(added.rowCount).toBe(1);
    }
    const batch = {
      action: 'CANCEL',
      jobs: ids.slice(0, 2).map((key) => ({ id: key, state: 'QUEUED', fence: 0 })),
    };
    expect((await reader.page.request.get(api)).status()).toBe(403);
    expect((await reader.page.request.post(api, { data: batch })).status()).toBe(403);
    expect(
      (
        await request.post(api, { data: { ...batch, jobs: [batch.jobs[0], batch.jobs[0]] } })
      ).status(),
    ).toBe(422);
    await page.goto('/report-designer');
    const monitor = page.getByTestId('report-operations');
    await monitor.getByRole('button').first().click({ timeout: 30000 });
    const queue = monitor.getByTestId('job-queue');
    await queue.getByRole('button', { name: /查看任务队列|View queue/ }).click({ timeout: 15000 });
    await queue.getByRole('searchbox').fill(first, { timeout: 15000 });
    const state = queue.getByRole('combobox');
    await state.selectOption('QUEUED');
    const all = queue.getByRole('checkbox', { name: /全选当前结果|Select all results/ });
    await all.check();
    await expect(queue.getByRole('checkbox', { checked: true })).toHaveCount(3);
    const retry = queue.getByRole('button', { name: /立即重试|Retry now/ });
    await expect(retry).toBeDisabled();
    await queue.screenshot({ path: testInfo.outputPath('queue.png') });
    expect(
      (await request.post('/api/report-jobs/' + ids[1] + '/cancel?fence=0')).ok(),
    ).toBeTruthy();
    page.once('dialog', (dialog) => dialog.accept());
    await queue.getByRole('button', { name: /取消所选任务|Cancel selected jobs/ }).click();
    await expect(queue.getByRole('status')).toContainText(
      /(已处理|Applied) 1 · (已跳过|Skipped) 1/,
    );
    await queue.locator('summary').click();
    await expect(queue.getByRole('listitem')).toHaveCount(2);
    await expect(queue.getByRole('listitem').filter({ hasText: /已跳过|Skipped/ })).toHaveCount(1);
    for (const key of ids.slice(0, 2)) expect((await job(key)).state).toBe('CANCELLED');
    expect((await post(request, api, batch)).map((row: { result: string }) => row.result)).toEqual([
      'CHANGED',
      'CHANGED',
    ]);
    await state.selectOption('WAIT_RETRY');
    await all.check();
    page.once('dialog', (dialog) => dialog.accept());
    await retry.click();
    await expect(queue.getByRole('status')).toContainText(
      /(已处理|Applied) 1 · (已跳过|Skipped) 0/,
    );
    await expect.poll(async () => (await job(ids[2])).state, { timeout: 25000 }).toBe('SUCCEEDED');
    expect((await job(ids[2])).attempts).toBe(2);
    const download = await request.get('/api/report-artifacts/' + ids[2] + '/content');
    expect(download.status()).toBe(200);
    expect((await download.body()).subarray(0, 4).toString()).toBe('%PDF');
    const events = await db.query(
      "select action from ab_report_directory_event where report_pid=$1 and action like 'QUEUE_%' order by action",
      [pid],
    );
    expect(events.rows).toEqual([{ action: 'QUEUE_CANCEL' }, { action: 'QUEUE_RETRY' }]);
  } finally {
    await db.query(
      "update ab_report_job set state='CANCELLED',finished_at=now(),lease_until=null where run_id=$1 and id=any($2::uuid[]) and finished_at is null",
      [runId, ids],
    );
    await db.end();
    await reader.context.close();
  }
};
