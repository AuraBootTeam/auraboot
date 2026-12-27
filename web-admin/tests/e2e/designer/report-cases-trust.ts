import { probeIssuedLinks } from './report-tenant-probe';
import { test, expect, type APIRequestContext, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  block,
  actor,
  sealBlock,
  catalogApi,
  command,
  orderEntry,
  portalApi,
  publishIndustry,
  sealedLineage,
  entryDatabase,
  periodOrders,
  anomalyOrders,
  driftFixture,
} from './report-dataset-support';

export const checkH00DeadlineMatchesTheSealedResultIn =
  (lang: string, mode: string): Scenario =>
  async ({ page, request, baseURL }) => {
    test.setTimeout(120000);
    const code = id();
    await page.context().addCookies([{ name: 'locale', value: lang, url: baseURL! }]);
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: code,
      e2et_order_amount: 73,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
    const doc = orderEntry(code);
    delete doc.fill;
    if (mode === 'block') {
      const table = block(
        { kind: 'model', modelCode: 'e2et_order' },
        'e2et_order_remark',
        'e2et_order_amount',
      );
      table.datasets[0].fields.push({
        id: 'e2et_order_title',
        type: 'string',
        nullable: false,
        label: 'Title',
      });
      table.datasets[0].filters = doc.datasets[0].filters;
      Object.assign(doc, table, { title: code });
    }
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    for (const design of [true, false]) {
      await page.setViewportSize({ width: 1366, height: 850 });
      const issue = page.waitForResponse(
        (r) => r.url().endsWith('/api/report-runs') && r.request().method() === 'POST',
        { timeout: 60000 },
      );
      await page.goto((design ? '/report-designer/' : '/reports/view/') + pid);
      const root = page.getByTestId(design ? 'report-runtime' : 'reader-query');
      if (design) {
        await root.locator('summary').first().click({ timeout: 30000 });
        await root.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
      }
      const job = (await (await issue).json()).data;
      const time = root.getByTestId('sealed-preview').getByTestId('result-expiry');
      await expect(time).toHaveAttribute('datetime', job.expiresAt, { timeout: 25000 });
      const expected = await page.evaluate(
        ({ lang, deadline }) =>
          new Intl.DateTimeFormat(lang, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'longOffset',
          }).format(new Date(deadline)),
        { lang, deadline: job.expiresAt },
      );
      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(time).toBeVisible();
        await expect(time).toHaveText((lang === 'zh-CN' ? '有效期至 ' : 'Expires ') + expected);
        await expect(root).not.toContainText(/保留 24 小时|kept for 24 hours/);
      }
    }
  };

export const checkH02DynamicLibraryRejectsAShiftedFavorite: Scenario = async ({ request }) => {
  const prefix = id();
  const ids = [];
  for (const suffix of ['a', 'b', 'c']) {
    const code = prefix + suffix,
      doc = orderEntry(code);
    delete doc.fill;
    const { pid } = await save(request, code, doc);
    ids.push(pid);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
  }
  const first = '/api/report-library/page?size=2&section=all&query=' + prefix;
  async function boundary() {
    const { items, next } = (await (await request.get(first)).json()).data;
    expect(items).toHaveLength(2);
    expect(next).toBeTruthy();
    return first + '&cursor=' + encodeURIComponent(next);
  }
  const pid = ids[2],
    url = '/api/report-publications/' + pid;
  let old = await boundary();
  await post(request, portalApi, { action: 'FAVORITE', pid, favorite: true });
  expect((await request.get(old)).status()).toBe(409);
  await post(request, portalApi, { action: 'FAVORITE', pid, favorite: false });
  old = await boundary();
  const doc = orderEntry(prefix + '0');
  delete doc.fill;
  const edit = await request.put('/api/report-definitions/' + pid, {
    data: { revision: 1, title: doc.title, dsl: doc },
  });
  expect((await edit.json()).data.version).toBe(2);
  await post(request, url, { action: 'PUBLISH', revision: 2, expected: 1, role: '*' });
  expect((await request.get(old)).status()).toBe(409);
  old = await boundary();
  await post(request, url, { action: 'WITHDRAW', expected: 2 });
  expect((await request.get(old)).status()).toBe(409);
  expect((await (await request.get(first)).json()).data.next).toBeFalsy();
  await post(request, url, { action: 'PUBLISH', revision: 2, expected: 3, role: '*' });
  const last = await boundary();
  expect((await (await request.get(last)).json()).data.items).toHaveLength(1);
};

export const checkH07VerifyImportedSheetAgainstLiveTotals =
  (sheet: string): Scenario =>
  async ({ page: admin, browser, request: setup }, info) => {
    test.setTimeout(180000);
    const { read } = await import('./report-output-c05');
    const code = id();
    for (const amount of [25, 15]) {
      await post(setup, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: 'North',
        e2et_order_date: '2024-02-01',
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const doc = periodOrders(code);
    doc.parameters = [];
    const ds = doc.datasets[0];
    ds.filters = ds.filters.slice(0, 1);
    ds.grain = ['e2et_order_remark', 'e2et_order_amount'];
    const designer = await actor(admin, browser, ['model.e2et_order.read', 'e2et.order.read']);
    try {
      const page = designer.page;
      const request = page.request;
      expect(designer.permissions).not.toContain('report.publication.review');
      const { market } = await publishIndustry(page, setup, code, doc);
      const wizard = market.getByTestId('template-workbook');
      await wizard.locator('summary').click();
      const upload = async (root: Locator, sample: number, cycle = false, chart = false) => {
        const buffer = execFileSync('python3', [
          '-c',
          `
import io,sys
from openpyxl import Workbook
w=Workbook()
s=w.active
s.title='${sheet}'
s.append(['${sheet === 'Budget' ? 'Budget variance' : 'North orders'}'])
s.merge_cells('A1:B1')
s.append(['Value',${sample}])
s.append(['${sheet === 'Budget' ? 'Variance' : 'North total'}','${cycle ? '=B3' : sheet === 'Budget' ? '=B2-30' : '=B2'}'])
s.print_title_rows='1:1'
if ${chart ? 'True' : 'False'}:
 from openpyxl.chart import PieChart,Reference
 pie=PieChart()
 pie.add_data(Reference(s,min_col=2,min_row=2,max_row=3))
 s.add_chart(pie,'D1')
out=io.BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`,
        ]);
        await root.locator('input[type=file]').setInputFiles({
          name: sheet + '.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer,
        });
      };
      await upload(wizard, 35, true);
      await expect(wizard.getByRole('alert')).toContainText(sheet + '!B3');
      await upload(wizard, 35);
      await wizard.getByRole('button', { name: /采用推荐映射|Apply suggested mappings/ }).click();
      await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveValue('B2');
      await wizard.locator('details summary').click();
      await wizard.getByRole('checkbox').check();
      await wizard.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
      const proof = page.getByTestId('workbook-proof');
      const compare = proof.getByRole('button', { name: /重新验算|Recalculate and compare/ });
      await compare.click();
      await expect(proof.getByRole('alert')).toContainText(/关键差异|Critical differences/);
      await expect(proof.getByRole('row').filter({ hasText: sheet + '!B2' })).toContainText('40');
      await proof.screenshot({ path: info.outputPath('mismatch.png') });
      const save = async () => {
        await command(page, /重新编译|Recompile/).click();
        await command(page, /保存报表|Save report/).click({ timeout: 20000 });
      };
      await save();
      await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 30000 });
      const pid = page.url().split('/').at(-1)!;
      const definition = '/api/report-definitions/' + pid;
      const draft = await read(request, definition);
      const publish = '/api/report-publications/' + pid;
      const release = { action: 'PUBLISH', revision: draft.version, expected: 0, role: '*' };
      const denied = await request.post(publish, { data: release });
      expect(denied.status(), await denied.text()).toBe(422);
      expect(await denied.text()).toContain('WORKBOOK_VALUE');
      await page.reload();
      const book = page.getByTestId('workbook');
      if (sheet === 'GroupedOrders') {
        await upload(book, 40, false, true);
        await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
        await expect(proof.getByRole('alert')).toBeVisible();
        await expect(proof).toContainText(/原对象未还原|Object omitted/);
        await command(page, /^撤销$|^Undo$/).click();
      }
      await upload(book, 40);
      await expect(book.getByTestId('mapping-plan')).toContainText(/已复用映射|Reused matching/);
      await expect(book.getByLabel(/目标格|Target cell/)).toHaveValue('B2');
      await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
      await expect(book.getByTestId('excel-review')).toHaveCount(0);
      await page.locator('[data-slot="B3"]').click();
      const bar = page.getByLabel(/公式栏|Formula bar/);
      await bar.fill('123');
      await bar.press('Enter');
      await expect(proof.getByRole('alert')).toBeVisible();
      await expect(proof).toContainText(sheet + '!B3');
      await command(page, /^撤销$|^Undo$/).click();
      await compare.click();
      await expect(proof).toContainText(/已验算|Calculated/);
      await expect(proof.getByRole('alert')).toHaveCount(0);
      const saved = page.waitForResponse(
        (r) => r.url().endsWith(definition) && r.request().method() === 'PUT',
      );
      await save();
      expect((await saved).ok()).toBeTruthy();
      const current = await read(request, definition);
      expect(current.version).toBeGreaterThan(draft.version);
      const approved = { ...release, revision: current.version };
      if (sheet === 'Budget') {
        const review = '/api/report-reviews/' + pid;
        const peer = await actor(admin, browser, [
          'model.e2et_order.read',
          'e2et.order.read',
          'report.publication.review',
        ]);
        try {
          const submit = () =>
            post(request, review, { ...approved, action: 'REQUEST', note: '核对预算差异' });
          const first = await submit();
          await post(peer.page.request, review, {
            action: 'REJECT',
            id: first,
            note: '重新复核总额',
          });
          const second = await submit();
          expect(second).not.toBe(first);
          await post(peer.page.request, review, {
            action: 'APPROVE',
            id: second,
            note: '已核对',
          });
          expect(
            (await read(request, review)).reviews.map((r: { state: string }) => r.state),
          ).toEqual(expect.arrayContaining(['REJECTED', 'APPROVED']));
        } finally {
          await peer.context.close();
        }
      } else {
        const changed = structuredClone(current.dsl);
        changed.layout.repeatHeaderRows = 0;
        const update = async (revision: number, dsl: unknown) => {
          const res = await request.put(definition, {
            data: { revision, dsl, title: current.dsl.title },
          });
          expect(res.status(), await res.text()).toBe(200);
          return (await res.json()).data.version;
        };
        const revision = await update(current.version, changed);
        const blocked = await request.post(publish, { data: { ...approved, revision } });
        expect(blocked.status()).toBe(422);
        expect(await blocked.text()).toContain('WORKBOOK_PAGE');
        await post(request, publish, {
          ...approved,
          revision: await update(revision, current.dsl),
        });
      }
    } finally {
      await designer.context.close();
    }
  };

export const checkH07xI07GroupMappingAcrossReportsLocked: Scenario = async (
  { request, page, browser },
  info,
) => {
  test.setTimeout(210000);
  const { read } = await import('./report-output-c05');
  const code = id();
  for (const [area, day, amount] of [
    ['North', '2024-02-01', 15],
    ['North', '2024-02-01', 10],
    ['North', '2024-02-02', 20],
    ['South', '2024-02-01', 35],
    ['South', '2024-03-01', 90],
  ] as const) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: area,
      e2et_order_date: day,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const doc = periodOrders(code);
  doc.parameters = [];
  const ds = doc.datasets[0];
  ds.filters = ds.filters.slice(0, 1);
  ds.grain = ['e2et_order_remark', 'e2et_order_date', 'e2et_order_amount'];
  const designer = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  try {
    const tab = designer.page,
      client = tab.request;
    const { market, open } = await publishIndustry(tab, request, code, doc);
    const wizard = market.getByTestId('template-workbook');
    const upload = async (value: number) => {
      await wizard.locator('summary').click();
      const buffer = execFileSync('python3', [
        '-c',
        `
from openpyxl import Workbook
from openpyxl.styles import Font
import io,sys
w=Workbook()
s=w.active
s.title='Sales'
s.append(['Group','订单日期','Value'])
s.append(['North','2024-02-01',${value}])
s.append([None,'2024-02-02',20])
s.append(['South','2024-02-01',35])
s.append(['Total',None,'=C2+C3+C4'])
s.merge_cells('A2:A3')
s['C1'].font=Font(bold=True)
s.column_dimensions['B'].width=24
s.print_title_rows='1:1'
o=io.BytesIO()
w.save(o)
sys.stdout.buffer.write(o.getvalue())`,
      ]);
      await wizard.locator('input[type=file]').setInputFiles({
        name: 'sales.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      });
    };
    await upload(25);
    await wizard.getByRole('button', { name: /采用推荐映射|Apply suggested mappings/ }).click();
    await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveCount(3);
    await expect(wizard.getByText('Group = North', { exact: true })).toHaveCount(2);
    await wizard.getByLabel(/业务期间|Business period/).selectOption('e2et_order_date');
    await wizard.locator('details summary').click();
    for (const c of await wizard.getByRole('checkbox').all()) await c.check();
    const date = wizard.getByTestId('locked-input').locator('input');
    await date.nth(0).fill('2024-02-01');
    await date.nth(1).fill('2024-02-29');
    const archive = tab.waitForResponse(
      (r) => r.url().endsWith('/api/report-workbooks') && r.request().method() === 'POST',
    );
    await wizard.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
    const saved = await archive;
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const input = saved.request().postDataJSON();
    for (const kind of ['omission', 'width', 'unlocked', 'merge', 'literal']) {
      const data = structuredClone(input);
      const reference = data.proof.sheets[0];
      const at = (ref: string) => reference.checks.find((c: { ref: string }) => c.ref === ref);
      if (kind === 'omission')
        reference.checks = reference.checks.filter((c: { ref: string }) => c.ref !== 'C3');
      if (kind === 'width') reference.widths[1]++;
      if (kind === 'unlocked') delete at('C2').locked;
      if (kind === 'merge') reference.merges = [];
      if (kind === 'literal') at('A2').content.text = 'South';
      const denied = await client.post('/api/report-workbooks', { data });
      expect(denied.status(), kind).toBe(422);
    }
    const forged = await client.post('/api/report-workbooks', {
      data: { ...input, digest: '0'.repeat(64) },
    });
    expect(forged.status()).toBe(422);
    const proof = tab.getByTestId('workbook-proof');
    await expect(proof.getByTestId('proof-inputs')).toContainText('2024-02-29');
    await proof.getByRole('button', { name: /重新验算|Recalculate and compare/ }).click();
    await expect(proof).toContainText(/已验算|Calculated/);
    await expect(proof.getByRole('alert')).toHaveCount(0);
    const visual = proof.getByTestId('layout-proof');
    await visual.locator('summary').click();
    await expect(visual.locator('canvas')).toHaveCount(3);
    await expect(visual.locator('p')).toContainText(/· 0$/);
    await proof.screenshot({ path: info.outputPath('locked.png') });
    await command(tab, /重新编译|Recompile/).click();
    await command(tab, /保存报表|Save report/).click({ timeout: 20000 });
    await tab.waitForURL(/report-designer\/[^/]+$/, { timeout: 30000 });
    const pid = tab.url().split('/').at(-1)!;
    const path = '/api/report-definitions/' + pid;
    const draft = await read(client, path);
    const pub = '/api/report-publications/' + pid;
    let revision = draft.version;
    const update = async (dsl: unknown) => {
      const response = await client.put(path, { data: { revision, dsl, title: draft.dsl.title } });
      expect(response.ok(), await response.text()).toBeTruthy();
      revision = (await response.json()).data.version;
    };
    const release = () =>
      client.post(pub, { data: { action: 'PUBLISH', expected: 0, revision, role: '*' } });
    for (const kind of ['dimension', 'cross', 'global', 'formula', 'page']) {
      const data = structuredClone(input);
      const cells = data.proof.sheets[0].checks;
      const target = cells.find((c: { ref: string }) => c.ref === 'C2');
      const changed = structuredClone(draft.dsl);
      if (kind === 'page') {
        data.proof.sheets[0].page.orientation = 'landscape';
        changed.page.orientation = 'landscape';
      } else if (kind === 'formula') {
        const formula = cells.find((c: { ref: string }) => c.ref === 'C5');
        const expr = formula.content.expr;
        expr.op = 'sub';
        changed.layout.cells.find((c: { id: string }) => c.id === formula.id).content =
          formula.content;
      } else {
        if (kind === 'dimension') target.groupMatch[0].field = 'e2et_order_title';
        if (kind === 'cross') target.groupMatch[1].value = '2024-02-02';
        if (kind === 'global') delete target.groupMatch;
        changed.measures.find((m: { id: string }) => m.id === target.content.measure).groupMatch =
          target.groupMatch;
      }
      const receipt = await post(client, '/api/report-workbooks', data);
      changed.workbookProof = { ...data.proof, ...receipt };
      await update(changed);
      const denied = await release();
      expect(denied.status(), kind + (await denied.text())).toBe(422);
      expect(await denied.text()).toContain(
        kind === 'page'
          ? 'WORKBOOK_PAGE'
          : kind === 'formula'
            ? 'WORKBOOK_VALUE'
            : 'WORKBOOK_GROUP',
      );
    }
    const stripped = structuredClone(draft.dsl);
    delete stripped.workbookProof;
    const bypass = await client.put(path, {
      data: { revision, dsl: stripped, title: draft.dsl.title },
    });
    expect(bypass.status(), await bypass.text()).toBe(400);
    expect(await bypass.text()).toContain('WORKBOOK_ARCHIVE_REQUIRED');
    for (const kind of ['archive', 'layout', 'inputs']) {
      const changed = structuredClone(draft.dsl);
      if (kind === 'archive') changed.workbookProof.digest = '0'.repeat(64);
      if (kind === 'inputs') changed.workbookProof.inputs[0].value = '{}';
      if (kind === 'layout') changed.layout.columns[1].widthMm += 2;
      await update(changed);
      if (kind === 'layout') {
        await tab.reload();
        await expect(proof).toContainText(/列宽变化|Column width/);
        await visual.locator('summary').click();
        await expect(visual.locator('p')).toContainText(/· [1-9]\d*$/);
        await proof.screenshot({ path: info.outputPath('overlay.png') });
      }
      const denied = await release();
      expect(denied.status(), await denied.text()).toBe(422);
      expect(await denied.text()).toContain(
        kind === 'layout' ? 'WORKBOOK_LAYOUT' : 'WORKBOOK_ARCHIVE',
      );
    }
    await update(draft.dsl);
    const ok = await release();
    expect(ok.status(), await ok.text()).toBe(200);
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: 'North',
      e2et_order_date: '2024-02-01',
      e2et_order_amount: 5,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
    await update(draft.dsl);
    const stale = await client.post(pub, {
      data: { action: 'PUBLISH', expected: 1, revision, role: '*' },
    });
    expect(stale.status(), await stale.text()).toBe(422);
    expect(await stale.text()).toContain('WORKBOOK_VALUE');
    const mapping = '/api/report-workbooks/mappings/' + input.structure;
    expect(await read(request, mapping)).toEqual([]);
    const shared = await read(client, mapping);
    expect(shared).toHaveLength(3);
    expect(Object.keys(shared[0]).sort()).toEqual(['field', 'fieldType', 'ref', 'tab']);
    await open();
    await upload(99);
    await expect(wizard.getByTestId('mapping-plan')).toContainText(/其他报表|another report/);
    await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveCount(3);
    await wizard.locator('details summary').click();
    await expect(wizard.getByRole('checkbox').first()).toBeChecked();
    await expect(wizard.getByRole('checkbox').first()).toBeDisabled();
    await wizard.getByLabel(/业务期间|Business period/).selectOption('e2et_order_date');
    await expect(wizard.getByTestId('locked-input').locator('input').first()).toHaveValue('');
    await expect(wizard).toContainText('Sales!C2 · 99');
  } finally {
    await designer.context.close();
  }
};

// Both logical sources use the real fixture model. Batch identity separates the
// warehouse register from the count sheets, even for the same warehouse key.
async function inventoryReplay(request: APIRequestContext, document: ReturnType<typeof block>) {
  const code = id();
  const area = 'e2et_order_remark';
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: ' Central ',
    e2et_order_amount: 300,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  const stock = structuredClone(document);
  stock.title = '库存盘点 ' + code;
  const register = stock.datasets[0];
  register.grain = [area];
  const counts = structuredClone(register);
  counts.id = 'counts';
  counts.filters.push({
    ...counts.filters[0],
    field: area,
    value: { kind: 'literal', value: ' Central ' },
  });
  register.filters[0].value.value = code;
  stock.datasets.push(counts);
  stock.measures.push({ ...stock.measures[0], id: 'quantity', dataset: 'counts', label: '实盘' });
  const recipe = {
    document: stock,
    joins: [
      {
        dataset: 'counts',
        keys: [{ master: area, detail: area }],
        unique: true,
        rejectOrphans: true,
        fillZero: false,
      },
    ],
    steps: [
      { kind: 'clean', field: area, op: 'trim' },
      {
        kind: 'group',
        keys: [area],
        metrics: [
          { id: 'stock', op: 'sum', field: 'quantity', label: '实盘' },
          { id: 'baseline', op: 'sum', field: 'e2et_order_amount', label: '台账' },
        ],
      },
    ],
  };
  const shape = await post(request, catalogApi + '/preflight', recipe);
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  return async (total: string, client?: APIRequestContext) => {
    const path = client ? '/api/report-portal/explore/follow-up' : '/api/report-portal/follow-up';
    const rows = await post(client ?? request, path, {
      action: 'LIST',
      page: 1,
      dataset: {
        source: { kind: 'shared', code, version: 1 },
        fields: shape.fields,
        grain: shape.grain,
        filters: [{ field: area, operator: 'eq', value: { kind: 'literal', value: 'Central' } }],
        _trace: { field: 'stock', op: 'sum' },
      },
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row._comparison).toEqual({
        metric: '实盘',
        actual: total,
        reference: '台账',
        baseline: '300',
        difference: total === '400' ? '100' : '25',
      });
      expect(row._proof).toMatchObject({ origins: 2, effects: 2, selected: 1 });
      expect(row).toMatchObject({ _total: total, _readOnly: true, _evidence: 'MARGINAL' });
      expect(row).not.toHaveProperty('pid');
    }
    expect(rows[0]._origin).not.toEqual(rows[1]._origin);
    return code;
  };
}

export const checkI05SealedKindContributionSourceCorrectionAnd =
  (kind: string, inventory = false): Scenario =>
  async ({ request, page, browser }, info) => {
    test.setTimeout(150000);
    const { code, area, document } = await anomalyOrders(request, true, inventory);
    const replay = inventory ? await inventoryReplay(request, document) : undefined;
    if (replay) {
      await replay('400');
      const explorer = await actor(
        page,
        browser,
        ['model.e2et_order.read', 'e2et.order.read', 'report.analysis.explore'],
        'all',
        false,
      );
      try {
        expect(explorer.permissions).not.toContain('report.definition.manage');
        await replay('400', explorer.page.request);
      } finally {
        await explorer.context.close();
      }
    }
    const checked = (await (await request.get(catalogApi + '/' + code + '/1/check')).json()).data;
    const doc = structuredClone(document);
    doc.datasets = [
      {
        id: 'orders',
        fields: checked.fields,
        grain: checked.grain,
        filters: [],
        orderBy: [],
        source: { kind: 'shared', code, version: 1 },
      },
    ];
    const chart = load('charts.block').layout.blocks.find(
      (b: { kind: string }) => b.kind === 'chart',
    );
    chart.series[0].measure = 'amount';
    chart.dataset = 'orders';
    if (kind === 'block') {
      doc.layout.blocks = [
        {
          id: 'byArea',
          kind: 'groupedTable',
          dataset: 'orders',
          groups: [{ field: area, subtotal: false }],
          measures: ['amount'],
          grandTotal: true,
          repeatHeader: true,
        },
        chart,
      ];
    } else {
      doc.layout = {
        kind,
        dataset: 'orders',
        sheet: { name: 'Check', position: 0 },
        rows: [{ id: 'row', heightMm: 9 }],
        columns: [
          { id: 'region', widthMm: 42 },
          { id: 'total', widthMm: 42 },
        ],
        freeze: { rows: 0, columns: 0 },
        repeatHeaderRows: 0,
        merges: [],
        cells: ['region', 'total'].map((key, i) => ({
          id: key,
          row: 'row',
          column: key,
          style: i ? 'money' : 'note',
          content: i
            ? { kind: 'measure', measure: 'amount' }
            : { kind: 'dimension', field: area, expand: 'down', order: 'asc' },
          scope: {
            left: i ? { mode: 'explicit', cell: 'region' } : { mode: 'none' },
            top: { mode: 'none' },
          },
        })),
      };
    }
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const job = await sealBlock(page);
    const sealed = page.getByTestId('sealed-preview'),
      trace = sealed.getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    const cell = sealed.locator('[data-instance]').filter({ hasText: '400' }).first();
    const position = await cell.getAttribute('data-instance');
    await cell.click();
    const review = trace.getByTestId('instance-review');
    const path = '/api/report-portal/follow-up';
    const listed = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().postDataJSON().action === 'LIST',
    );
    await review
      .getByRole('button', { name: /核查该实例贡献|Inspect instance contributions/ })
      .click();
    const response = await listed;
    expect(response.ok(), (await response.text()).slice(0, 240)).toBeTruthy();
    const source = (await response.json()).data[0];
    expect(source._instance).toEqual({ run: job.runId, position, value: '400' });
    expect(source._proof).toMatchObject({
      origins: 1,
      effects: 1,
      selected: 1,
      reconciled: '400',
    });
    await expect(review.getByTestId('trace-proof')).toContainText('Central');
    const opening = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().postDataJSON().action === 'CREATE',
    );
    page.once('dialog', (d) => d.accept());
    await review.getByRole('button', { name: /发起跟进|Follow up/ }).click();
    const task = (await (await opening).json()).data[0]._task;
    expect(task).toMatch(/^report-[a-f0-9]{64}$/);
    if (kind === 'block') {
      const line = (await (await request.get('/api/report-runs/' + job.runId + '/pages/1')).json())
        .data.pages[0].lines;
      const y = line.findIndex((l: { component: string }) => l.component === chart.id);
      const index = line[y].categories.indexOf('Central');
      const result = await post(request, path, {
        page: 1,
        action: 'LIST',
        dataset: { _instance: { run: job.runId, position: [1, y, index, 0].join('/') } },
      });
      expect(result[0]._total).toBe('400');
      expect(result[0]._task).toBeUndefined();
      const graph = await sealedLineage(request, job.runId);
      const chartNode = graph.nodes!.findIndex((n) => n.kind === 'BLOCK' && n.target === chart.id);
      expect(chartNode).toBeGreaterThanOrEqual(0);
      await trace
        .getByLabel(/选择结果或依赖|Select result or dependency/)
        .selectOption(String(chartNode));
      await review.getByLabel(/核查分组|Review group/).selectOption({ label: 'Central' });
      await review
        .getByRole('button', { name: /核查该实例贡献|Inspect instance contributions/ })
        .click();
      await expect(review.getByTestId('contribution')).toContainText('400 → 0');
      await expect(review.getByRole('link', { name: /查看跟进|View follow-up/ })).toHaveCount(0);
    }
    const change = await request.put('/api/dynamic/e2et_order/' + source.pid, {
      data: { e2et_order_amount: 325 },
    });
    expect(String((await change.json()).code)).toMatch(/^(0|200)$/);
    const staleCheck = await request.post(path, {
      data: { pid: task, action: 'RESOLVE', dataset: { _expected: '400' } },
    });
    expect(staleCheck.status()).toBe(409);
    await page.goto('/inbox');
    const item = page.locator('[data-testid^="inbox-row-"]').filter({ hasText: task.slice(7, 15) });
    await item.locator('[data-testid^="inbox-item-"]').click({ timeout: 20000 });
    const follow = page.getByTestId('follow-record');
    await expect(follow.getByTestId('trace-verification')).toContainText('-75', {
      timeout: 20000,
    });
    await expect(follow).toContainText(position!);
    await expect(follow).toContainText('Central');
    page.once('dialog', (d) => d.accept());
    await follow.getByRole('button', { name: /标记完成|Mark complete/ }).click();
    await expect(follow).toContainText(/完成时|At resolution/);
    await page.reload();
    await expect(follow).toContainText(/完成时|At resolution/);
    await follow.getByRole('button', { name: /回看原封存页|View original page/ }).click();
    const original = follow.getByTestId('trace-page').locator('[data-review-target=true]');
    await expect(original).toHaveAttribute('data-instance', position!);
    await expect(original).toContainText('400');
    await follow.screenshot({ path: info.outputPath('verified.png') });
    const [record] = await post(request, path, { pid: task, action: 'OPEN' });
    await probeIssuedLinks(page, browser, [{ path, data: { pid: task, action: 'OPEN' } }]);
    if (replay) {
      const paired = await replay('325');
      const reader = await actor(
        page,
        browser,
        ['report.analysis.explore', 'model.e2et_order.read', 'e2et.order.read'],
        'all',
        false,
      );
      try {
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          expected: 0,
          revision: 1,
          role: reader.roleCode,
        });
        const tab = reader.page;
        await tab.goto('/reports/view/' + pid);
        const panel = tab.getByTestId('reader-review');
        await panel.getByRole('button', { name: /核对数据与跟进|Reconcile and follow up/ }).click();
        const catalog = panel.getByTestId('business-catalog');
        await catalog.getByRole('searchbox').fill(paired);
        await catalog
          .getByRole('article')
          .filter({ hasText: paired })
          .getByRole('button', { name: /分析与问数|Analyze and ask/ })
          .click();
        await panel.getByRole('combobox').first().selectOption(area);
        await panel.getByRole('combobox').nth(1).selectOption('stock');
        await panel.getByRole('button', { name: /查询并核对|Run check/ }).click();
        await panel
          .getByRole('row')
          .filter({ hasText: 'Central' })
          .getByRole('button', { name: /^325(\.00)?$/ })
          .click();
        await expect(panel.getByTestId('published-comparison')).toContainText(/325.*300.*25/);
        await expect(panel.getByRole('button', { name: /发起跟进|Follow up/ })).toHaveCount(0);
        await expect(tab).toHaveURL(new RegExp('/reports/view/' + pid + '$'));
      } finally {
        await reader.context.close();
      }
    }
    expect(record._resolved).toBe('325');
    expect(record._verification).toEqual({ before: '400', current: '325', delta: '-75' });
    expect(record._instance).toEqual(source._instance);
    const stale = await request.post(path, {
      data: {
        action: 'CREATE',
        page: 1,
        pid: source.pid,
        dataset: { _instance: source._instance },
      },
    });
    expect(stale.status()).toBe(422);
    await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
    expect((await request.post(path, { data: { pid: task, action: 'OPEN' } })).ok()).toBeFalsy();
  };

export const checkI06ReviewMissingReferencesRejectStaleRepair: Scenario = async (
  { request, page, browser },
  info,
) => {
  test.setTimeout(120000);
  const { doc, code, publish } = await driftFixture(request);
  const { pid } = await save(request, id(), doc);
  const path = '/api/report-definitions/' + pid;
  const url = '/api/report-portal/stewards/dependencies';
  const get = async () => (await (await request.get(path)).json()).data;
  const before = await get();
  const review = (version: number, repairToken?: string) =>
    post(request, url, { report: pid, version, repairToken });
  const db = await entryDatabase();
  try {
    const lose = async () =>
      expect(
        (
          await db.query(
            'delete from ab_report_source_ref where report_pid=$1 and source_code=$2',
            [pid, code],
          )
        ).rowCount,
      ).toBe(1);
    await lose();
    await db.query(
      `insert into ab_report_source_ref(tenant_id,report_pid,source_code,source_version)
 select -1,pid,'isolated','7' from ab_report where pid=$1`,
      [pid],
    );
    await db.query(
      `insert into ab_report_dataset_revision(tenant_id,env_id,code,revision,action,title,definition,author)
 select tenant_id,-1,code,98,action,title,definition,author from ab_report_dataset_revision where code=$1 and revision=1`,
      [code],
    );
    const stale = await review(before.version);
    const reader = await actor(page, browser, [], 'all', false, true);
    try {
      for (const repairToken of [undefined, stale.token]) {
        const res = await reader.page.request.post(url, {
          data: { report: pid, version: before.version, repairToken },
        });
        expect(res.status()).toBe(403);
      }
    } finally {
      await reader.context.close();
    }
    expect(stale.indexed).toEqual([]);
    expect(stale.available).toEqual([{ code, version: '1' }]);
    expect(stale.state).toBe('drift');
    await publish(1);
    const update = async (revision: number, version: number) => {
      const dsl = structuredClone(before.dsl);
      dsl.datasets[0].source.version = version;
      const res = await request.put(path, { data: { revision, dsl, title: before.title } });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).data.version;
    };
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: before.version, repairToken: stale.token },
        })
      ).status(),
    ).toBe(409);
    const second = await update(before.version, 2);
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: before.version, repairToken: stale.token },
        })
      ).status(),
    ).toBe(409);
    expect((await review(second)).indexed).toEqual([{ code, version: '2' }]);
    const reverted = await update(second, 1);
    await lose();
    const check = await review(reverted);
    expect(check.available).toEqual([{ code, version: '2' }]);
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: reverted, repairToken: 'invalid' },
        })
      ).status(),
    ).toBe(409);
    await page.goto('/home?workspace=analysis#manage');
    const assets = page.getByTestId('asset-stewards');
    await assets.locator('summary').click({ timeout: 30000 });
    await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
    await assets.getByLabel(/治理范围|Asset scope/).selectOption('impact');
    await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
    const panel = assets.getByTestId('dependency-review');
    await panel.getByRole('button', { name: /复核来源依赖|Review dependencies/ }).click();
    await expect(panel).toContainText(code + ' · v1');
    await expect(panel).toContainText(code + ' · v2');
    await panel.screenshot({ path: info.outputPath('repair.png') });
    await panel.getByRole('button', { name: /确认修复引用|Confirm index repair/ }).click();
    await expect.poll(async () => (await review(reverted)).state).toBe('aligned');
    expect((await review(reverted, check.token)).state).toBe('aligned');
    expect((await get()).version).toBe(reverted);
    expect(
      (
        await db.query(
          "select detail from ab_report_directory_event where report_pid=$1 and action='REF_REPAIR'",
          [pid],
        )
      ).rows,
    ).toEqual([{ detail: { version: reverted, before: [], after: [{ code, version: '1' }] } }]);
    expect(
      (
        await db.query(
          'select source_code from ab_report_source_ref where tenant_id=-1 and report_pid=$1',
          [pid],
        )
      ).rows,
    ).toEqual([{ source_code: 'isolated' }]);
  } finally {
    await db.query('delete from ab_report_source_ref where tenant_id=-1 and report_pid=$1', [pid]);
    await db.query('delete from ab_report_dataset_revision where env_id=-1 and code=$1', [code]);
    await db.end();
  }
};
