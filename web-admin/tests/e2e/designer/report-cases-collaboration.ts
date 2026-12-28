import { test, expect, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  post,
  save,
  actor,
  sequenceFixture,
  orderEntry,
  entryApi,
  publishEntry,
  reductionFixture,
  entryDatabase,
  entryLedger,
} from './report-dataset-support';

export const checkP1B03ModeCompareRecheckAndUndo =
  (mode: string): Scenario =>
  async ({ page, request, browser }, info) => {
    const { code, record } = await sequenceFixture(request, 4);
    const doc = reductionFixture(code);
    doc.parameters = [
      { id: 'batch', kind: 'text', label: 'Batch', required: true, input: 'user', default: code },
    ];
    if (mode === 'block')
      doc.layout = {
        kind: 'block',
        blocks: [
          {
            kind: 'groupedTable',
            id: 'grouped',
            dataset: 'orders',
            repeatHeader: true,
            grandTotal: true,
            groups: [{ field: 'seq', subtotal: true }],
            measures: ['amount'],
          },
        ],
      };
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const q = page.getByTestId('report-quality');
    await q.locator('summary').first().click();
    const path = '/api/report-definitions/quality/repair';
    if (mode === 'cellGrid')
      await page
        .getByTestId('trial-panel')
        .getByText(/试算参数|Trial parameters/)
        .click();
    const batch = page.getByRole('textbox', { name: 'Batch', exact: true }).first();
    await batch.fill(code + 'X');
    const field = q.getByTestId('repair-field');
    await field.selectOption('seq');
    const review = q.getByTestId('repair-review-results');
    const response = page.waitForResponse((r) => r.url().endsWith(path), { timeout: 20000 });
    await review.click();
    const first = await response;
    expect(first.status(), await first.text()).toBe(200);
    const data = first.request().postDataJSON();
    expect(data.parameters.batch).toBe(code + 'X');
    const proof = (await first.json()).data.proof;
    const table = q.getByTestId('repair-difference');
    const total = table.locator('[data-kind="total"] td');
    await expect(total).toHaveText([/Total|合计/, '4', '10', '6']);
    const cells = table.locator('[data-kind="' + (mode === 'block' ? 'block' : 'cell') + '"]');
    await expect(cells).toHaveCount(mode === 'block' ? 3 : 4);
    await expect(cells.filter({ hasText: /^[^←]*\[4, 1\]/ }).locator('td')).toHaveText([
      /.+/,
      '1',
      '4',
      '3',
    ]);
    if (mode === 'cellGrid')
      await expect(cells.filter({ hasText: /^1!B1/ }).locator('td')).toHaveText([
        /B1.*B2.*B2.*B2.*B2/,
        '4',
        '10',
        '6',
      ]);
    await table.screenshot({ path: info.outputPath(mode + '-diff.png') });
    const confirm = q.getByTestId('repair-confirm');
    await confirm.click();
    const receipt = q.getByTestId('repair-restored');
    await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('10');
    const api = '/api/report-definitions/' + pid;
    const original = (await (await request.get(api)).json()).data;
    expect(original.dsl.measures[0].field).toBe('amount');
    await q.getByTestId('repair-rollback').click();
    await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('4');
    await expect(field).toHaveValue('amount');
    await q.getByTestId('repair-operation').selectOption('avg');
    const again = page.waitForRequest((r) => r.url().endsWith(path), { timeout: 20000 });
    await review.click();
    expect((await again).postDataJSON().parameters.batch).toBe(code + 'X');
    await expect(total).toHaveText([/Total|合计/, '4', '1', '-3']);
    if (mode === 'cellGrid') {
      await confirm.click();
      await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('1');
      await q.getByTestId('repair-rollback').click();
      await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('4');
      const update = await request.put('/api/dynamic/e2et_order/' + record.pid, {
        data: { e2et_order_amount: 7 },
      });
      expect(String((await update.json()).code)).toMatch(/^(0|200)$/);
      const changed = await request.post(path, { data: { ...data, expected: proof } });
      expect(changed.status()).toBe(409);
      expect(await changed.text()).toContain('STALE_PROOF');
    } else {
      const denied = await actor(page, browser, [], 'all', false);
      try {
        expect(
          (await denied.page.request.post(path, { data: { ...data, expected: proof } })).status(),
        ).toBe(403);
      } finally {
        await denied.context.close();
      }
      expect(
        (
          await request.post(path, {
            data: { ...data, parameters: { batch: 'other' }, expected: proof },
          })
        ).status(),
      ).toBe(409);
      const changed = await request.put(api, {
        data: { revision: original.version, title: doc.title, dsl: doc },
      });
      expect(changed.ok()).toBeTruthy();
      await confirm.click();
      await expect(q.getByTestId('repair-review').getByRole('alert')).toContainText(
        /已变化|changed/,
      );
      await expect(confirm).toHaveCount(0);
    }
  };

export const checkP1B03OnlyRepairsTheZeroInstance: Scenario = async ({ page, request }, info) => {
  const { code } = await sequenceFixture(request, 3);
  const doc = reductionFixture(code);
  doc.policy.divisionByZero = 'error';
  doc.measures[0].field = 'seq';
  const one = { kind: 'number', value: '1' };
  const ref = (cell: string) => ({
    kind: 'cell',
    cell,
    columnMode: 'relative',
    rowMode: 'relative',
  });
  for (const [id, column, op, left, right] of [
    ['denominator', 'c', 'sub', ref('detail'), one],
    ['ratio', 'd', 'div', one, ref('denominator')],
  ]) {
    doc.layout.columns.push({ id: column, widthMm: 32 });
    doc.layout.cells.push({
      id,
      row: 'line',
      column,
      scope: doc.layout.cells[2].scope,
      content: { kind: 'formula', expr: { kind: 'binary', op, left, right } },
    });
  }
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const quality = page.getByTestId('report-quality');
  await quality.locator('summary').first().click();
  await quality.getByTestId('repair-dynamic').click();
  const difference = quality.getByTestId('repair-difference');
  await expect(difference.locator('[data-kind="cell"] td')).toHaveText([
    /D2.*C2/,
    '#DIV/0!',
    '0',
    '—',
  ]);
  await expect(difference.locator('[data-kind="total"] td')).toHaveText([
    /Total|合计/,
    '6',
    '6',
    '0',
  ]);
  await difference.screenshot({ path: info.outputPath('expanded.png') });
  await quality.getByTestId('repair-confirm').click();
  await quality.getByTestId('repair-rollback').click();
  await expect(quality.getByTestId('repair-restored')).toContainText('#DIV/0!');
};

export const checkP1B04ModeWorkbookNullsKeysReorder =
  (mode: string): Scenario =>
  async ({ page, request, baseURL }, info) => {
    test.setTimeout(110000);
    const english = mode === 'count' || mode === 'row';
    if (!baseURL) throw new Error('Missing browser base URL');
    await page
      .context()
      .addCookies([{ name: 'locale', value: english ? 'en-US' : 'zh-CN', url: baseURL }]);
    const code = id(),
      doc = orderEntry(code),
      target = doc.fill.tables[0];
    const upstream = structuredClone(doc.datasets[0]);
    upstream.id = 'source';
    upstream.filters[0].value.value = code + 'src';
    doc.datasets.push(upstream);
    const source = structuredClone(target);
    source.dataset = 'source';
    source.title = 'Inputs';
    source.single = mode === 'broadcast';
    delete source.columns[0].cell;
    source.columns[1].required = false;
    source.columns[2].initial = code + 'src';
    target.columns[1].required = false;
    target.columns[1].region = { mode, dataset: 'source', field: 'e2et_order_amount' };
    doc.fill.tables.unshift(source);
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await page.goto('/reports/view/' + pid);
    const entry = page.getByTestId('report-entry');
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    const tools = entry.getByTestId('entry-tools');
    const download = page.waitForEvent('download');
    await tools.getByRole('button', { name: /下载填报模板|Download entry template/ }).click();
    const x = await import('xlsx');
    const book = x.read(readFileSync(await (await download).path()), { type: 'buffer' });
    const line = (k: string, n: number | null, title: string, b: string | boolean) => [
      k,
      n,
      title,
      'normal',
      'draft',
      b,
    ];
    x.utils.sheet_add_aoa(
      book.Sheets[book.SheetNames[0]],
      source.single
        ? [line('A', null, code + 'src', false)]
        : [
            line('A', 0.1, code + 'src', false),
            line('B', null, code + 'src', '是'),
            line('C', 0.2, code + 'src', true),
          ],
      { origin: 'A2' },
    );
    x.utils.sheet_add_aoa(
      book.Sheets[book.SheetNames[1]],
      [line('X', 777, code, 'No'), line('X', 777, code, '是'), line('Z', 777, code, false)],
      { origin: 'A2' },
    );
    await tools.getByTestId('entry-workbook').setInputFiles({
      name: 'entry.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: x.write(book, { type: 'buffer', bookType: 'xlsx' }),
    });
    const staged = tools.getByTestId('entry-staged');
    await expect(staged).toBeVisible();
    await expect(staged).not.toContainText(/777|false|true/i);
    await expect(
      staged.getByRole('cell', { name: english ? 'No' : '否', exact: true }).first(),
    ).toBeVisible();
    await expect(
      staged.getByRole('cell', { name: english ? 'Yes' : '是', exact: true }).first(),
    ).toBeVisible();
    await staged.screenshot({ path: info.outputPath(mode + '-preview.png') });
    await staged.getByRole('button', { name: /载入并纠错|Load for correction/ }).click();
    const issues = tools.getByTestId('entry-issues');
    await expect(issues.getByRole('button')).toHaveCount(1);
    await issues.getByRole('button').click();
    await expect(entry.locator('#entry-2-2-1')).toBeFocused();
    await entry.locator('#entry-2-2-1').fill('Y');
    const amounts = async () =>
      Promise.all([1, 2, 3].map((i) => entry.locator('#entry-2-' + i + '-2').inputValue()));
    const initial = source.single
      ? ['', '', '']
      : mode === 'row'
        ? ['0.1', '', '0.2']
        : Array(3).fill(mode === 'sum' ? '0.3' : '2');
    expect(await amounts()).toEqual(initial);
    if (!source.single)
      await entry
        .locator('#entry-area-0')
        .getByRole('button', { name: /上移 2|Move up 2/ })
        .click();
    await entry
      .locator('#entry-area-1')
      .getByRole('button', { name: /上移 2|Move up 2/ })
      .click();
    await expect(entry.locator('#entry-2-1-1')).toHaveValue('Y');
    const expected = mode === 'row' ? ['', '0.1', '0.2'] : initial;
    expect(await amounts()).toEqual(expected);
    await expect(issues.getByRole('button')).toHaveCount(0);
    const submit = entry.getByRole('button', { name: /提交填报|Submit entry/ });
    const sending = page.waitForResponse(
      (r) => r.url().endsWith(entryApi) && r.request().postDataJSON().action === 'SUBMIT',
      { timeout: 35000 },
    );
    await submit.click();
    const response = await sending;
    expect(response.status(), (await response.text()).slice(0, 250)).toBe(200);
    const data = response.request().postDataJSON();
    const posted = (await response.json()).data;
    expect(posted.current.state).toBe('POSTED');
    expect(
      posted.rows.main.map((r: { values: { e2et_order_amount: number | null } }) =>
        String(r.values.e2et_order_amount ?? ''),
      ),
    ).toEqual(expected);
    const replay = await post(request, entryApi, data);
    expect(replay.current.revision).toBe(1);
    const conflicting = structuredClone(data);
    conflicting.rows.main[0].values.e2et_order_remark = 'Other';
    const conflict = await request.post(entryApi, { data: conflicting });
    expect(conflict.status()).toBe(409);
    expect(await conflict.text()).toContain('ENTRY_REPLAY');
    const bad = structuredClone(data);
    bad.period = '2026-10';
    bad.requestId = randomUUID();
    bad.rows.main[1].key = bad.rows.main[0].key;
    const duplicate = await request.post(entryApi, { data: bad });
    expect(duplicate.status()).toBe(422);
    expect(await duplicate.text()).toContain('ENTRY_KEYS/2/2');
    const db = await entryDatabase();
    try {
      expect(await entryLedger(db, pid)).toEqual({
        entries: 1,
        revision: 1,
        events: 1,
        periods: 1,
      });
      const stored = await db.query(
        'select e2et_order_remark as k,e2et_order_amount as n,e2et_order_urgent as flag from mt_e2et_order where e2et_order_title=$1 order by k',
        [code],
      );
      expect(stored.rows.map((r) => r.k)).toEqual(['X', 'Y', 'Z']);
      expect(stored.rows.map((r) => r.flag)).toEqual([false, true, false]);
      expect(stored.rows.map((r) => (r.n === null ? '' : String(Number(r.n))))).toEqual([
        expected[1],
        expected[0],
        expected[2],
      ]);

      // Reuse the exact workbook payload for every mode. A 501-character remark
      // passes form validation but exceeds the physical varchar(500) on the last row.
      const counts = async () =>
        (
          await db.query(
            `
            select
              (select count(*)::int from mt_e2et_order where e2et_order_title in ($1,$2)) as records,
              (select count(*)::int from ab_data_change_log where model_code='e2et_order'
                and snapshot_after->>'e2et_order_title' in ($1,$2)) as audits`,
            [code, code + 'src'],
          )
        ).rows[0];
      const size = data.rows.source.length + data.rows.main.length;
      expect(await counts()).toEqual({ records: size, audits: size });
      const ledger = await entryLedger(db, pid);
      const invalid = structuredClone(data);
      invalid.period = '2026-12';
      invalid.requestId = randomUUID();
      invalid.rows.main.at(-1).values.e2et_order_remark = 'Z'.repeat(501);
      const failure = await request.post(entryApi, { data: invalid });
      expect(failure.status(), (await failure.text()).slice(0, 160)).toBe(422);
      expect(await failure.text()).toContain('ENTRY_BUSINESS/2/3');
      expect(await entryLedger(db, pid)).toEqual(ledger);
      expect(await counts()).toEqual({ records: size, audits: size });

      for (const replay of [false, true]) {
        const left = {
          ...data,
          period: replay ? '2027-01' : '2026-12',
          requestId: randomUUID(),
        };
        const right = replay ? left : structuredClone(left);
        if (!replay) {
          right.requestId = randomUUID();
          right.rows.main[0].values.e2et_order_remark = 'competitor';
        }
        const race = await Promise.all(
          [left, right].map((payload) => request.post(entryApi, { data: payload, timeout: 35000 })),
        );
        expect(race.map((r) => r.status()).sort()).toEqual(replay ? [200, 200] : [200, 409]);
        if (replay)
          expect((await race[0].json()).data.current.id).toBe(
            (await race[1].json()).data.current.id,
          );
        else expect(await race.find((r) => !r.ok())!.text()).toContain('ENTRY_REVISION');
        const total = replay ? 3 : 2;
        expect(await entryLedger(db, pid)).toEqual({
          entries: total,
          revision: 1,
          events: total,
          periods: total,
        });
        expect(await counts()).toEqual({ records: total * size, audits: total * size });
      }
    } finally {
      await db.end();
    }
  };

export const checkP1B04ConcurrentRequestsReplayACommitted: Scenario = async ({ request }) => {
  const db = await entryDatabase();
  try {
    for (const same of [true, false]) {
      const { cmd, code } = await publishEntry(request);
      const data = (amount: number) => ({
        ...cmd,
        action: 'SUBMIT',
        expected: 0,
        requestId: randomUUID(),
        rows: {
          main: [{ key: 'a', values: { e2et_order_remark: 'East', e2et_order_amount: amount } }],
        },
      });
      const left = data(11),
        right = same ? left : data(37);
      const results = await Promise.all(
        [left, right].map((data) => request.post(entryApi, { data, timeout: 35000 })),
      );
      expect(results.map((r) => r.status()).sort()).toEqual(same ? [200, 200] : [200, 409]);
      const winner = results[0].ok() ? 0 : 1;
      const posted = (await results[winner].json()).data;
      if (same) expect((await results[1].json()).data.current.id).toBe(posted.current.id);
      else expect(await results[1 - winner].text()).toContain('ENTRY_REVISION');
      expect(await entryLedger(db, cmd.pid)).toEqual({
        entries: 1,
        events: 1,
        revision: 1,
        periods: 1,
      });
      expect(
        (
          await db.query(
            'select e2et_order_amount::int as n from mt_e2et_order where e2et_order_title=$1',
            [code],
          )
        ).rows,
      ).toEqual([{ n: winner ? 37 : 11 }]);
    }
  } finally {
    await db.end();
  }
};

export const checkP1B04FailedLastRowDuringRevision: Scenario = async ({ page, request }, info) => {
  const { code, cmd } = await publishEntry(request);
  const db = await entryDatabase();
  try {
    const rows = {
      main: ['East', 'West'].map((key, i) => ({
        key,
        values: { e2et_order_remark: key, e2et_order_amount: i ? 20 : 10 },
      })),
    };
    const posted = await post(request, entryApi, {
      ...cmd,
      rows,
      action: 'SUBMIT',
      requestId: randomUUID(),
      expected: 0,
    });
    await post(request, entryApi, {
      ...cmd,
      id: posted.current.id,
      action: 'REOPEN',
      requestId: randomUUID(),
      expected: 1,
    });
    const before = await entryLedger(db, cmd.pid);
    expect(before).toEqual({ entries: 1, events: 2, revision: 2, periods: 1 });
    const records = async () =>
      (
        await db.query(
          'select pid,e2et_order_amount,updated_at from mt_e2et_order where e2et_order_title=$1 order by pid',
          [code],
        )
      ).rows;
    const previous = await records();
    expect(previous).toHaveLength(2);
    await page.goto('/reports/view/' + cmd.pid);
    const entry = page.getByTestId('report-entry');
    await entry.getByLabel(/填报期间|Entry period/).fill(cmd.period, { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    const submit = entry.getByRole('button', { name: /提交填报|Submit entry/ });
    const last = entry.locator('#entry-1-2-2');
    await entry.locator('#entry-1-1-2').fill('70');
    await last.fill('-1');
    await submit.click();
    await expect(last).toBeFocused();
    await last.fill('10000000000000000');
    await submit.click();
    await expect(entry.locator('#entry-row-1-2')).toBeFocused();
    await expect(entry.getByRole('alert')).toContainText(/2.*业务校验|2.*business validation/);
    await entry.screenshot({ path: info.outputPath('row-error.png') });
    expect(await records()).toEqual(previous);
    expect(await entryLedger(db, cmd.pid)).toEqual(before);
    await last.fill('80');
    await submit.click();
    await expect(entry.getByRole('status').filter({ hasText: /已入账|Posted/ })).toContainText(
      'v3',
    );
    expect(await entryLedger(db, cmd.pid)).toEqual({ ...before, revision: 3, events: 3 });
    const changed = await records();
    expect(changed.map((r) => r.pid)).toEqual(previous.map((r) => r.pid));
    expect(changed.map((r) => Number(r.e2et_order_amount)).sort()).toEqual([70, 80]);
  } finally {
    await db.end();
  }
};

export const checkB05CollaboratorsMergeAdditionsRemovalAndMovement: Scenario = async (
  { browser, page, request },
  info,
) => {
  test.setTimeout(120000);
  const peer = await actor(page, browser, ['dashboard.read', 'dashboard.update']);
  const dash = await post(request, '/api/dashboards', {
    title: '协作 ' + id(),
    scope: 'global',
    layoutConfig: { columns: 12, rowHeight: 60, gap: 12 },
    widgets: [],
  });
  const api = '/api/dashboards/' + dash.pid;
  const mine = page.getByTestId('big-screen-mode'),
    other = peer.page.getByTestId('big-screen-mode');
  const heading = /标题内容|Heading text/;
  const add = async (root: Locator, title: string, y: number) => {
    await root.getByRole('button', { name: /＋ (标题|Heading)/ }).click();
    await root.getByLabel(heading).fill(title);
    await root.getByTestId('screen-y').fill(String(y));
  };
  try {
    await post(request, api + '/publish', {});
    for (const p of [page, peer.page]) {
      await p.setViewportSize({ width: 1480, height: 1060 });
      await p.goto('/dashboards/view/' + dash.code);
      await p.getByTestId('screen-open').click({ timeout: 20000 });
      await p.getByTestId('screen-edit').click({ timeout: 15000 });
      if (p === page) {
        await add(mine, '销售', 30);
        await add(mine, '旧数据', 200);
        await mine.getByTestId('screen-save').click();
        await mine.getByTestId('screen-edit').click();
      }
    }
    await mine.getByRole('button', { name: '2 · 旧数据' }).click();
    await mine.getByRole('button', { name: /^移除$|^Remove$/ }).click();
    await add(mine, '订单', 300);
    await other.getByTestId('screen-x').fill('170');
    await add(other, '库存', 480);
    await mine.getByTestId('screen-save').click();
    await expect(mine.getByTestId('screen-edit')).toBeVisible();
    await expect(other.getByRole('button', { name: '订单', exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(other.getByRole('button', { name: '旧数据', exact: true })).toHaveCount(0);
    await expect(other.getByLabel(heading)).toHaveValue('库存');
    await other.getByTestId('screen-save').click();
    await expect(other.getByTestId('screen-edit')).toBeVisible();
    const result = (await (await request.get(api)).json()).data.layoutConfig.screen;
    expect(result.slides[0].items).toHaveLength(3);
    expect(result.slides[0].items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: '销售', x: 170 }),
        expect.objectContaining({ title: '库存' }),
        expect.objectContaining({ title: '订单' }),
      ]),
    );
    await expect(mine.getByTestId('screen-tile')).toHaveCount(3, { timeout: 15000 });
    for (const [i, root] of [mine, other].entries()) {
      await root.getByTestId('screen-edit').click();
      await root.getByTestId('screen-x').fill(i ? '250' : '200');
      await root.getByTestId('screen-y').fill(i ? '120' : '80');
    }
    await mine.getByTestId('screen-save').click();
    const conflicts = other.getByTestId('merge-item');
    await expect(conflicts).toHaveCount(2, { timeout: 15000 });
    await expect(other.getByTestId('screen-save')).toBeDisabled();
    await conflicts.filter({ hasText: 'X' }).getByTestId('choose-mine').click();
    await expect(other.getByTestId('merge')).toBeDisabled();
    await conflicts.filter({ hasText: 'Y' }).getByTestId('choose-theirs').click();
    await other.getByTestId('coedit').screenshot({ path: info.outputPath('choices.png') });
    await other.getByTestId('merge').click();
    await other.getByTestId('screen-save').click();
    await expect(other.getByTestId('screen-edit')).toBeVisible();
    const saved = (await (await request.get(api)).json()).data.layoutConfig.screen;
    expect(saved.revision).not.toBe(result.revision);
    expect(saved.slides[0].items[0]).toMatchObject({ title: '销售', x: 250, y: 80 });
  } finally {
    await peer.context.close();
    await request.delete(api);
  }
};

export const checkReconnectsAfter60SecondsOfflineRetainingFilters =
  (live: boolean): Scenario =>
  async ({ page, request }, info) => {
    test.setTimeout(155000);
    const dash = await post(request, '/api/dashboards', {
      title: '移动放映 ' + id(),
      scope: 'global',
      layoutConfig: { columns: 12, rowHeight: 60, gap: 12 },
      widgets: [
        {
          id: 'sales',
          type: 'smart-rich-text',
          title: '销售',
          x: 0,
          y: 0,
          w: 4,
          h: 2,
          config: { content: '销售经营总览' },
        },
      ],
    });
    const api = '/api/dashboards/' + dash.pid;
    const screen = page.getByTestId('big-screen-mode');
    try {
      await post(request, api + '/publish', {});
      await page.goto('/dashboards/view/' + dash.code);
      await page.getByTestId('screen-open').click({ timeout: 20000 });
      await screen.getByTestId('screen-edit').click({ timeout: 15000 });
      await screen.getByTestId('screen-filter').fill('区域');
      await screen.getByTestId('screen-choices').fill('North,South');
      await screen.getByTestId('screen-rotate-interval').selectOption('30');
      if (live) {
        await screen.getByTestId('studio-tab-5').click();
        await screen.getByTestId('live-model').fill('e2et_order');
      }
      await screen.getByTestId('copy-slide').click();
      await screen.getByTestId('slide-title').fill('区域分布');
      await screen.getByTestId('screen-save').click();
      await screen.getByTestId('screen-pause').click();
      const south = screen
        .getByTestId('global-panel')
        .getByRole('button', { name: 'South', exact: true });
      await south.click();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(screen.getByTestId('screen-canvas')).toHaveAttribute('data-flow', 'stack');
      await expect(screen.getByTestId('screen-tile')).toContainText('销售经营总览');
      await screen.screenshot({
        path: info.outputPath(live ? 'live-portrait.png' : 'portrait.png'),
      });
      await screen.getByTestId('screen-zoom').tap();
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(screen.getByTestId('screen-zoom')).toHaveAttribute('aria-pressed', 'true');
      await screen.screenshot({
        path: info.outputPath(live ? 'live-expanded.png' : 'expanded.png'),
      });
      await screen.getByTestId('screen-zoom').tap();
      await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2');
      if (live)
        await expect(screen.getByTestId('live-events')).toContainText(
          /推送订阅|Live subscription/,
          { timeout: 15000 },
        );
      if (live) {
        await page.evaluate(() =>
          window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
        );
        await expect(page.getByTestId('reader-shield')).toBeVisible();
        await page.evaluate(() =>
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
        );
        await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2', { timeout: 10000 });
        await expect(south).toHaveAttribute('aria-pressed', 'true');
      }
      const layoutConfig = (await (await request.get(api)).json()).data.layoutConfig;
      if (!live) {
        // A discarded tab can remount between the offline event and the next probe.
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await expect(page.getByTestId('reader-shield')).toBeVisible();
        await page.reload();
        await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2', { timeout: 15000 });
        await expect(south).toHaveAttribute('aria-pressed', 'true');
      }
      await page.context().setOffline(true);
      await expect(page.getByTestId('reader-shield')).toBeVisible();
      await expect(screen).toHaveCount(0);
      const start = Date.now();
      layoutConfig.screen.slides.reverse();
      layoutConfig.screen.slides[0].title = '区域分布 · 已更新';
      const saved = await request.put(api, { data: { layoutConfig } });
      expect(String((await saved.json()).code)).toMatch(/^(0|200)$/);
      await expect
        .poll(() => Date.now() - start, { intervals: [1000], timeout: 65000 })
        .toBeGreaterThanOrEqual(60000);
      await expect(screen).toHaveCount(0);
      await page.context().setOffline(false);
      await expect(screen.getByRole('heading', { name: '区域分布 · 已更新' })).toBeVisible({
        timeout: 20000,
      });
      if (live)
        await expect(screen.getByTestId('live-events')).toContainText(
          /推送订阅|Live subscription/,
          { timeout: 15000 },
        );
      await expect(screen.getByTestId('screen-page')).toHaveText('1 / 2');
      await expect(screen.getByTestId('screen-pause')).toHaveText(/继续轮播|Resume/);
      await expect(south).toHaveAttribute('aria-pressed', 'true');
      await expect(screen.getByTestId('screen-tile')).toContainText('销售经营总览');
      await page.setViewportSize({ width: 390, height: 844 });
      await screen.screenshot({
        path: info.outputPath(live ? 'live-resumed.png' : 'resumed.png'),
      });
    } finally {
      await page.context().setOffline(false);
      await request.delete(api);
    }
  };
