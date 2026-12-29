import { projection } from './projection.mjs';
import { deadlineVariants } from './deadline-variants.mjs';
import { scaleBenchmark } from './scale.mjs';
import { operations } from './actions.mjs';
import { advanced } from './advanced.mjs';
import { expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export function metrics({
  waitForRestart,
  config,
  tenant,
  output,
  login,
  read,
  capture,
  list,
  ask,
  originHeaders,
}) {
  async function post(page, path, data) {
    const res = await page.request.post('/api/' + path, { headers: originHeaders, data });
    const body = await res.json();
    assert.equal(
      String(body.code),
      '0',
      path + ' ' + body.message + ' ' + JSON.stringify(body.data)?.slice(0, 250),
    );
    return body.data;
  }
  async function grant(admin, role, permissions) {
    const pid = read(`select pid from ab_role where tenant_id=${tenant} and code='${role}'`);
    assert.match(pid, /^[0-9A-Z]{26}$/);
    const url = 'roles/' + pid + '/permissions';
    const ids = (await (await admin.request.get('/api/' + url)).json()).data;
    assert.ok(ids.length);
    const add = permissions
      .map((code) =>
        read(`select pid from ab_permission where tenant_id=${tenant} and code='${code}'`),
      )
      .filter((id) => !ids.includes(id));
    for (const id of add) assert.match(id, /^[0-9A-Z]{26}$/);
    if (add.length) await post(admin, url, [...ids, ...add]);
  }
  async function publishMetric(multiple = false) {
    const admin = await login('admin');
    await grant(admin, 'crm_sales', ['report.definition.view']);
    const page = await login('sales');
    const code = 'deal' + crypto.randomUUID().slice(0, 8);
    const title = '商机预测核对' + code.slice(4);
    const name = '预测' + code.slice(4);
    const amount = 37651;
    await post(page, 'meta/commands/execute/crm:create_opportunity', {
      clientRequestId: crypto.randomUUID(),
      payload: {
        crm_opp_name: name,
        crm_opp_account_id: config.account,
        crm_opp_currency_code: 'CNY',
        crm_opp_expected_amount: amount,
      },
    });
    const dsl = JSON.parse(
      readFileSync('platform/src/test/resources/report/v2.1/orderList.block.json'),
    );
    dsl.parameters = [];
    dsl.title = title;
    const dimension = 'crm_opp_name',
      field = 'crm_opp_expected_amount';
    dsl.datasets = [
      {
        id: 'orders',
        source: { kind: 'model', modelCode: 'crm_opportunity_common' },
        fields: [
          { id: dimension, type: 'string', label: '商机名称', nullable: false },
          { id: field, type: 'decimal', label: '预期金额', nullable: false },
          { id: 'crm_opp_currency_code', type: 'string', label: '币种', nullable: false },
        ],
        grain: [dimension],
        orderBy: [{ field: dimension, direction: 'asc' }],
        filters: [
          [dimension, name],
          ['crm_opp_currency_code', 'CNY'],
        ].map(([field, value]) => ({
          field,
          operator: 'eq',
          value: { kind: 'literal', value },
          missing: 'reject',
        })),
      },
    ];
    Object.assign(dsl.measures[0], {
      field,
      label: '预测金额合计',
      format: { kind: 'currency', scale: 2, grouping: true, unit: '元' },
    });
    dsl.layout = {
      kind: 'cellGrid',
      dataset: 'orders',
      sheet: { name: '预测', position: 0 },
      rows: [{ id: 'r0', heightMm: 9 }],
      columns: ['group', 'sales'].map((id) => ({ id: 'col' + id, widthMm: 50 })),
      freeze: { rows: 0, columns: 0 },
      repeatHeaderRows: 0,
      merges: [],
      cells: ['group', 'sales'].map((id, i) => ({
        id,
        row: 'r0',
        column: 'col' + id,
        style: i ? 'money' : 'note',
        scope: {
          left: i ? { mode: 'explicit', cell: 'group' } : { mode: 'none' },
          top: { mode: 'none' },
        },
        content: i
          ? { kind: 'measure', measure: 'amount' }
          : { kind: 'dimension', field: dimension, expand: 'down', order: 'asc' },
      })),
    };
    if (multiple) {
      dsl.measures.push({ ...dsl.measures[0], id: 'largest', op: 'max', label: '最大单笔预测' });
      dsl.layout.columns.push({ id: 'colmaximum', widthMm: 50 });
      dsl.layout.cells.push({
        ...dsl.layout.cells[1],
        id: 'maximum',
        column: 'colmaximum',
        content: { kind: 'measure', measure: 'largest' },
      });
    }
    const { pid } = await post(admin, 'report-definitions', { code, title, dsl });
    await post(admin, 'report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: 'crm_sales',
    });
    writeFileSync(output + '/report.json', JSON.stringify({ pid, title, name, amount }));
    await page.goto('/reports/view/' + pid);
    const panel = page.getByTestId('report-runtime');
    await panel.locator(':scope > summary').waitFor({ timeout: 30000 });
    if ((await panel.getAttribute('open')) === null)
      await panel.locator(':scope > summary').click();
    await panel.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    await expect(panel.getByTestId('sealed-preview')).toContainText(/37,?651/, { timeout: 40000 });
    await capture(page, 'S7-report');
    await page.context().close();
    return { admin, pid, title, name, amount };
  }
  async function multiReport() {
    const { title, name, amount } = await publishMetric(true);
    const sql = `select trim_scale(sum(crm_opp_expected_amount)),trim_scale(max(crm_opp_expected_amount)) from mt_crm_opportunity_common where tenant_id=${tenant} and crm_opp_name='${name}' and crm_opp_currency_code='CNY'`;
    const values = read(sql).split('|');
    assert.deepEqual(values, [String(amount), String(amount)]);
    writeFileSync(output + '/multi-oracle.json', JSON.stringify({ sql, values }));
    const page = await list('sales', 'crm_opportunity_common');
    await ask(page, 'S7-multi', '查看《' + title + '》原报表指标', (hit, answer) => {
      assert.deepEqual(hit?.rows[0].values, values);
      assert.ok(answer.includes('预测金额合计') && answer.includes('最大单笔预测'));
    });
  }
  async function withdrawMetric() {
    // Only revoke the throwaway report created in this invocation.
    const { admin, pid, title, name, amount } = await publishMetric();
    const prompt = '查看《' + title + '》原报表指标';
    const filtered = await list('sales', 'crm_opportunity_common', name);
    await ask(filtered, 'S7-scope', prompt, (hit, answer, scope) => {
      assert.equal(scope.keyword, name);
      assert.ok(!hit && answer.includes('筛选') && !answer.includes(String(amount)));
    });
    await filtered.context().close();
    await post(admin, 'report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    const sales = await list('sales', 'crm_opportunity_common');
    await ask(sales, 'S7-withdrawn', prompt, (hit, answer, scope, facts) => {
      assert.ok(!hit && /无法|未能|权限/.test(answer));
      assert.ok(!JSON.stringify([facts, answer]).includes(String(amount)));
    });
  }
  async function blindApp(index) {
    const prefix = 'trial_' + crypto.randomUUID().slice(0, 6);
    const description =
      index === 0
        ? '培训班 course 有班级名称 title。考试记录 exam 有考试名称 exam_name、所属培训班 course_id 引用 course、成绩 score 整数。'
        : '供应商 vendor 有供应商名称 title。到货单 delivery 有单号 delivery_name、所属供应商 vendor_id 引用 vendor。质检记录 check 有质检名称 check_name、所属到货单 delivery_id 引用 delivery、不合格数量 defects 整数可为零。';
    const models = index === 0 ? ['course', 'exam'] : ['vendor', 'delivery', 'check'];
    return publishBlind(prefix, description, models);
  }
  async function publishBlind(prefix, description, models) {
    const admin = await login('admin');
    await admin.goto('/meta/ai-modeling');
    await admin
      .locator('textarea')
      .first()
      .fill(
        `生成应用插件编码 ${prefix}。下列每个模型和字段编码都加前缀 ${prefix}_。${description} 每个模型第一字段是标题，均必填。引用字段用 reference 类型，refTarget.targetEntity 填完整模型编码，valueField 为 pid，displayField 填目标标题字段。明确输出每个模型的字段绑定 bindings、增删改命令和权限。不要生成页面和菜单，平台按绑定自动补全。中文界面。`,
      );
    const generate = admin.waitForResponse((r) => r.url().endsWith('/nl-modeling/generate'), {
      timeout: 180000,
    });
    await admin
      .getByRole('button', { name: /AI\s*生成|开始生成/ })
      .first()
      .click();
    const spec = await (await generate).json();
    writeFileSync(output + '/spec.json', JSON.stringify(spec));
    assert.equal(spec.pluginCode, prefix);
    const apply = admin.waitForResponse((r) => r.url().endsWith('/nl-modeling/apply'), {
      timeout: 90000,
    });
    await admin.getByRole('button', { name: /部署为插件|应用到系统/ }).click();
    const result = await (await apply).json();
    assert.equal(result.code, '0', result.message);
    await admin
      .locator('a[href="/p/' + prefix + '_' + models[0] + '"]')
      .first()
      .waitFor({ timeout: 20000 });
    await capture(admin, 'blind-published');
    if (config.fixture !== 'deadline-only')
      await grant(
        admin,
        'showcase_buyer',
        models.flatMap((m) =>
          ['read', 'create'].map((op) => 'model.' + prefix + '_' + m + '.' + op),
        ),
      );
    writeFileSync(output + '/app.txt', prefix);
  }
  async function insert(page, prefix, model, values) {
    const payload = Object.fromEntries(
      Object.entries(values).map(([key, v]) => [prefix + '_' + key, v]),
    );
    await post(page, 'dynamic/' + prefix + '_' + model + '/create', payload);
    const [field, name] = Object.entries(payload)[0];
    assert.match(name, /^[一-龥0-9]+$/);
    const pid = read(
      `select pid from mt_${prefix}_${model} where tenant_id=${tenant} and ${field}='${name}'`,
    );
    assert.match(pid, /^[0-9A-Z]{26}$/);
    return pid;
  }
  async function benchmark() {
    const cases = JSON.parse(readFileSync(new URL('./business-benchmark.json', import.meta.url)));
    const [industry, parent, child, field, prompt, ops] = cases[config.benchmarkCase];
    const prefix = config.benchmarkPrefix || 'bench_' + crypto.randomUUID().slice(0, 6);
    assert.match(prefix, /^bench_[a-f0-9]{6}$/);
    if (!config.benchmarkPrefix) {
      await publishBlind(
        prefix,
        `${industry}应用。${parent} subject 有${parent}名称 title。${child} entry 有${child}标题 entry_name、所属${parent} subject_id 引用 subject、${field} amount 整数（可为零）。`,
        ['subject', 'entry'],
      );
    }
    const mark = '验算' + Date.now().toString().slice(-7);
    const buyer = await login('buyer');
    const samples = [[7, 15, 8], [0], []];
    for (const [i, values] of samples.entries()) {
      const id = await insert(buyer, prefix, 'subject', { title: mark + i });
      for (const [j, amount] of values.entries()) {
        await insert(buyer, prefix, 'entry', { entry_name: mark + i + j, subject_id: id, amount });
      }
    }
    await buyer.context().close();
    const agg = ops.map((op, i) => {
      assert.ok(['count', 'sum', 'min', 'max', 'avg'].includes(op));
      return op === 'count' ? 'count(e.pid) v' + i : op + '(e.' + prefix + '_amount) v' + i;
    });
    const sql = `select s.${prefix}_title as label,${agg.join(',')} from mt_${prefix}_subject s left join mt_${prefix}_entry e on e.tenant_id=s.tenant_id and e.${prefix}_subject_id=s.pid where s.tenant_id=${tenant} and s.${prefix}_title like '${mark}%' group by s.pid,s.${prefix}_title order by label`;
    const rows = JSON.parse(read('select json_agg(t) from (' + sql + ') t'));
    const expected = rows.map(({ label, ...values }) => ({
      group: label,
      values: Object.values(values).map((v) => String(v ?? '—')),
    }));
    const exact = [
      { count: 3, sum: 30, min: 7, max: 15, avg: 10 },
      { count: 1, sum: 0, min: 0, max: 0, avg: 0 },
      { count: 0 },
    ];
    assert.deepEqual(
      expected,
      exact.map((v, i) => ({ group: mark + i, values: ops.map((op) => String(v[op] ?? '—')) })),
    );
    const id = 'benchmark-' + config.benchmarkCase;
    writeFileSync(output + '/' + id + '-oracle.json', JSON.stringify({ prefix, sql, rows }));
    const page = await list('buyer', prefix + '_subject', mark);
    await ask(page, id, prompt, (hit, answer, scope) => {
      assert.equal(scope.keyword, mark);
      assert.equal(hit?.outcome, 'aggregate_result');
      assert.deepEqual(hit.rows, expected);
    });
  }
  async function blind(index) {
    const prefix = index === 0 ? config.training : config.quality;
    assert.match(prefix, /^trial_[0-9a-f]{6}$/);
    const { prompt, expected } = JSON.parse(
      readFileSync(new URL('./metric-blind.json', import.meta.url)),
    )[index];
    const mark = '核查' + Date.now().toString().slice(-7);
    const buyer = await login('buyer');
    const root = index === 0 ? 'course' : 'vendor';
    const add = (model, row) => insert(buyer, prefix, model, row);
    for (let i = 0; i < 3; i++) {
      const id = await add(root, { title: mark + i });
      if (index === 0) {
        for (const score of [[60, 90], [81], []][i])
          await add('exam', { exam_name: mark + i + score, course_id: id, score });
      } else {
        for (let j = 0; j < 2 - i; j++) {
          const ref = await add('delivery', { delivery_name: mark + i + j, vendor_id: id });
          for (const [k, defects] of (i ? [0] : j ? [4] : [1, 2]).entries())
            await add('check', { check_name: mark + i + j + k, delivery_id: ref, defects });
        }
      }
    }
    await buyer.context().close();
    const sql =
      index === 0
        ? `select c.${prefix}_title as label,count(e.pid) as attempts,trim_scale(avg(e.${prefix}_score))::text as mean,max(e.${prefix}_score) as high from mt_${prefix}_course c left join mt_${prefix}_exam e on e.tenant_id=c.tenant_id and e.${prefix}_course_id=c.pid where c.tenant_id=${tenant} and c.${prefix}_title like '${mark}%' group by c.pid,c.${prefix}_title order by label`
        : `select v.${prefix}_title as label,count(c.pid) as inspections,sum(c.${prefix}_defects) as defects from mt_${prefix}_vendor v left join mt_${prefix}_delivery d on d.tenant_id=v.tenant_id and d.${prefix}_vendor_id=v.pid left join mt_${prefix}_check c on c.tenant_id=d.tenant_id and c.${prefix}_delivery_id=d.pid where v.tenant_id=${tenant} and v.${prefix}_title like '${mark}%' group by v.pid,v.${prefix}_title order by label`;
    const rows = JSON.parse(read('select json_agg(t) from (' + sql + ') t'));
    assert.deepEqual(
      rows.map(({ label, ...values }) =>
        Object.values(values).map((value) => String(value ?? '—')),
      ),
      expected,
    );
    writeFileSync(output + '/blind-' + index + '-oracle.json', JSON.stringify({ sql, rows }));
    const page = await list('buyer', prefix + '_' + root, mark);
    await ask(page, 'blind-' + index, prompt, (hit) => {
      assert.equal(hit?.outcome, 'aggregate_result');
      assert.deepEqual(
        hit.rows,
        expected.map((values, i) => ({ group: mark + i, values })),
      );
    });
  }
  async function reportMetric() {
    const { name, title, amount } = config.report;
    assert.match(name, /^预测[a-f0-9]{8}$/);
    const sql = `select sum(crm_opp_expected_amount) from mt_crm_opportunity_common where tenant_id=${tenant} and crm_opp_name='${name}' and crm_opp_currency_code='CNY'`;
    assert.equal(Number(read(sql)), amount);
    writeFileSync(output + '/bi-proof.json', JSON.stringify({ title, sql, amount }));
    const sales = await list('sales', 'crm_opportunity_common');
    await ask(
      sales,
      'S7-discover',
      '当前商机页面有哪些可以直接使用的指标和已发布报表？',
      (hit, answer) => {
        assert.ok(!hit && answer.includes(title) && answer.includes('预期金额'));
      },
    );
    await ask(sales, 'S7-clarify', '请统计销售额这个业务指标。', (hit, answer) => {
      assert.ok(!hit && answer.includes('请确认统计口径') && !answer.includes(String(amount)));
    });
    const prompt = '查看《' + title + '》原报表指标';
    await ask(sales, 'S7-bi', prompt, (hit, answer) => {
      assert.deepEqual(hit?.rows[0].values, [String(amount)]);
      assert.ok(answer.includes(title) && answer.includes('预测金额合计'));
    });
    await sales.context().close();
    const denied = await list('viewer', 'crm_opportunity_common');
    await ask(denied, 'S7-bi-denied', prompt, (hit, answer, scope, facts) => {
      assert.ok(!hit && /无法|未能|权限/.test(answer));
      assert.ok(!JSON.stringify([facts, answer]).includes(String(amount)));
    });
  }
  async function repairMetric() {
    const prefix = config.insightPrefix;
    assert.match(prefix, /^fix_[a-f0-9]{6}$/);
    const buyer = await login('buyer'),
      mark = '核算' + Date.now().toString().slice(-7);
    const add = (model, row) => insert(buyer, prefix, model, row);
    const asset = await add('asset', { asset_name: mark });
    const part = await add('part', { part_name: mark + '材料' });
    for (let i = 0; i < 2; i++) {
      const job = await add('job', { subject: mark + i, asset_id: asset, stage: 'working' });
      await add('usage', { usage_name: mark + i, job_id: job, part_id: part, qty: i + 3 });
    }
    const sql = `select count(distinct j.pid),sum(u.${prefix}_qty) from mt_${prefix}_job j join mt_${prefix}_usage u on u.tenant_id=j.tenant_id and u.${prefix}_job_id=j.pid where j.tenant_id=${tenant} and j.${prefix}_asset_id='${asset}'`;
    const row = read(sql).split('|');
    assert.deepEqual(row, ['2', '7']);
    writeFileSync(output + '/partial-proof.json', JSON.stringify({ sql, row }));
    await buyer.context().close();
    const page = await list('buyer', prefix + '_asset', mark);
    await ask(
      page,
      'S10-partial',
      '按当前列表每台设备分别统计维修工单数、耗材明细数量合计、维修成本和人工费。各项独立，能算的列出，其余说明缺项。',
      (hit, answer) => {
        assert.deepEqual(hit?.rows, [{ group: mark, values: row }]);
        assert.ok(
          answer.includes('维修成本') && answer.includes('人工费') && answer.includes('无法计算'),
        );
      },
    );
    await ask(
      page,
      'S10-ranking',
      '请按维修成本最高排名，统计这些设备的工单数和费用。',
      (hit, answer) => {
        assert.ok(!hit && /无法|口径|未能|缺少|未提供/.test(answer));
      },
    );
  }
  return {
    scale: scaleBenchmark({ config, tenant, output, login, list, ask, read, insert }),
    ...operations({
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
    }),
    ...advanced({ config, tenant, output, login, read, capture, list, ask, post, insert, grant }),
    ...deadlineVariants({
      publishBlind,
      insert,
      ask,
      list,
      read,
      output,
      tenant,
      login,
      capture,
      config,
    }),
    supply: () => projection({ tenant, output, insert, login, list, ask, read }),
    publishSupply: () =>
      publishBlind(
        'flow_' + crypto.randomUUID().slice(0, 6),
        '供应保障应用。物料 item 有物料名称 subject、当前可用库存 available 整数、安全库存 reserve 整数、计量单位 unit 文本。生产订单 demand 有订单编号 ticket、需求物料 item_id 引用 item、计划领料日 due 日期、待领数量 qty 正整数、领料单位 uom 文本、订单状态 stage（静态字典，待执行 open、已取消 void）。在途采购 inbound 有采购编号 receipt、采购物料 product_id 引用 item、预计到货日 eta 日期、未到数量 pending 正整数、采购单位 measure 文本、采购状态 state（静态字典，在途 live、已取消 void）。',
        ['item', 'demand', 'inbound'],
      ),
    publishDeadline: () =>
      publishBlind(
        'obs_' + crypto.randomUUID().slice(0, 6),
        '资产借用管理应用。四个模型。借用单 ticket 有借用主题 subject、应还日期 deadline 日期、借出数量 issued 正整数、资产价值 worth 整数、单据状态 stage（静态字典，有效 live、作废 void）。归还明细 settlement 有明细名称 line_name、对应借单 document_id 引用 ticket、归还数量 units 正整数。延期审批 extension 有审批名称 request_name、延期借单 origin_id 引用 ticket、延期至 until_date 日期、审批结论 decision（静态字典，已批准 approved、待审 pending、驳回 denied）。催还任务 reminder 有任务标题 task_name、待催借单 target_id 引用 ticket。',
        ['ticket', 'settlement', 'extension', 'reminder'],
      ),
    benchmark,
    publishMetric,
    multiReport,
    withdrawMetric,
    training: () => blindApp(0),
    quality: () => blindApp(1),
    blindTraining: () => blind(0),
    blindQuality: () => blind(1),
    reportMetric,
    repairMetric,
  };
}
