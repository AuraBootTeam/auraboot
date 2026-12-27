import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

export function advanced({
  config,
  tenant,
  output,
  login,
  read,
  capture,
  list,
  ask,
  post,
  insert,
  grant,
}) {
  function prefix() {
    assert.match(config.insightPrefix, /^fix_[a-f0-9]{6}$/);
    return config.insightPrefix;
  }

  async function repairV2() {
    const p = prefix();
    const { pluginCode, resources } = JSON.parse(readFileSync(config.repairSpec, 'utf8'));
    assert.equal(pluginCode, p);
    const admin = await login('admin');
    // Only normal business metadata. Historic rows remain NULL until the actual facts are known.
    const columns = [
      ['job', 'occurred', '故障日期', 'date'],
      ['job', 'completed', '完工日期', 'date'],
      ['job', 'fault', '故障分类', 'string'],
      ['job', 'labor', '人工费', 'money'],
      ['job', 'currency_code', '结算币种', 'string'],
      ['job', 'hours', '维修时长', 'decimal'],
      ['usage', 'unit_price', '实际单价', 'money'],
      ['usage', 'currency_code', '结算币种', 'string'],
      ['usage', 'line_cost', '耗材费用', 'money'],
      ['review', 'result', '复检结果', 'string'],
    ];
    for (const [model, field, label, dataType] of columns) {
      const modelCode = p + '_' + model;
      const code = p + '_' + (field === 'currency_code' ? model + '_' : '') + field;
      resources.fields.push({
        code,
        'displayName:zh-CN': label,
        'displayName:en': field.replaceAll('_', ' '),
        dataType,
        constraints: { required: false },
      });
      resources.bindings.push({
        modelCode,
        fieldCode: code,
        sequence: resources.bindings.filter((b) => b.modelCode === modelCode).length + 1,
        required: false,
        visible: true,
        editable: true,
      });
      for (const command of resources.commands.filter(
        (c) => c.modelCode === modelCode && ['create', 'update'].includes(c.type),
      )) {
        if (command.inputFields && !command.inputFields.includes(code))
          command.inputFields.push(code);
      }
      for (const page of resources.pages.filter((x) => x.modelCode === modelCode)) {
        const block = page.blocks.find((b) => Array.isArray(b.fields));
        if (block) block.fields.push({ field: code, colSpan: 6 });
      }
    }
    resources.commands.push({
      code: p + ':finish_job',
      modelCode: p + '_job',
      type: 'state_transition',
      stateField: p + '_stage',
      fromStates: ['working'],
      toState: 'fixed',
      permissions: ['model.' + p + '_job.update'],
      'displayName:zh-CN': '标记修复完成',
      'displayName:en': 'Mark repaired',
    });
    const historic = read(`select count(*) from mt_${p}_job where tenant_id=${tenant}`);
    assert.ok(Number(historic) > 0);
    writeFileSync(output + '/repair-v2.json', JSON.stringify({ pluginCode, resources }));
    await post(admin, 'agent/nl-modeling/apply', { pluginCode, resources });
    assert.equal(
      read(
        `select count(*) from mt_${p}_job where tenant_id=${tenant} and ${p}_labor is null and ${p}_occurred is null`,
      ),
      historic,
    );
    const page = await list('buyer', p + '_job');
    await capture(page, 'V2-jobs');
  }

  async function repairPeriod() {
    const p = prefix();
    const mark = '周期' + Date.now().toString().slice(-7);
    const buyer = await login('buyer');
    const add = (model, row) => insert(buyer, p, model, row);
    const today = read('select current_date');
    const quarter = read("select date_trunc('quarter',current_date)::date");
    const last = read("select (date_trunc('quarter',current_date)-interval '1 day')::date");
    for (let i = 0; i < 3; i++) {
      const asset = await add('asset', { asset_name: mark + i });
      for (const [j, [occurred, labor, stage]] of [
        [
          [today, 60, 'fixed'],
          [quarter, 40, 'working'],
          [last, 80, 'fixed'],
        ],
        [[today, 10, 'working']],
        [[last, 40, 'fixed']],
      ][i].entries()) {
        await add('job', {
          subject: mark + '工单' + i + j,
          asset_id: asset,
          stage,
          occurred,
          labor,
          job_currency_code: 'CNY',
          fault: '轴承',
          ...(stage === 'fixed' ? { completed: occurred, hours: 2 } : {}),
        });
      }
    }
    await buyer.context().close();
    const page = await list('buyer', p + '_asset', mark);
    const from = `from mt_${p}_asset a left join mt_${p}_job j on j.tenant_id=a.tenant_id and j.${p}_asset_id=a.pid where a.tenant_id=${tenant} and a.${p}_asset_name like '${mark}%' group by a.pid,a.${p}_asset_name`;
    const current = `j.${p}_occurred>=date_trunc('quarter',current_date) and j.${p}_occurred<date_trunc('quarter',current_date)+interval '3 months'`;
    const prior = `j.${p}_occurred>=date_trunc('quarter',current_date)-interval '3 months' and j.${p}_occurred<date_trunc('quarter',current_date)`;
    async function verify(id, message, base, expression, values) {
      const sql = `select label,x,y,${expression} as result from (select a.${p}_asset_name as label,${base} ${from}) facts order by label`;
      const rows = JSON.parse(read('select json_agg(r) from (' + sql + ') r'));
      const expected = rows.map(({ label, x, y, result }) => ({
        group: label,
        values: [x, y, result].map((v) => String(v ?? '—')),
      }));
      assert.deepEqual(
        expected.map((r) => r.values),
        values,
      );
      writeFileSync(output + '/' + id + '-oracle.json', JSON.stringify({ sql, rows }));
      await ask(page, id, message, (hit, answer, scope) => {
        assert.equal(scope.keyword, mark);
        assert.deepEqual(hit?.rows, expected);
        assert.ok(hit.columns[0].includes('故障日期') && hit.columns[1].includes('故障日期'));
        assert.ok(hit.columns[2].includes('%'));
      });
    }
    await verify(
      'S10-rate',
      '按当前列表每台设备统计本季度按故障日期发生的维修工单。依次列出维修状态为已修复的工单数、全部工单数、前者占后者的百分比。没有工单也列出。',
      `count(j.pid) filter(where ${current} and j.${p}_stage='fixed') x,count(j.pid) filter(where ${current}) y`,
      '100*x::numeric/nullif(y,0)',
      [
        ['1', '2', '50'],
        ['0', '1', '0'],
        ['0', '0', '—'],
      ],
    );
    await verify(
      'S10-growth',
      '按当前列表每台设备统计维修工单，按故障日期，依次列出本季度人工费合计、上季度人工费合计、环比增长率。只统计人民币，没有记录的设备也列出。',
      `sum(j.${p}_labor) filter(where ${current} and j.${p}_job_currency_code='CNY') x,sum(j.${p}_labor) filter(where ${prior} and j.${p}_job_currency_code='CNY') y`,
      '100*(x-y)/nullif(y,0)',
      [
        ['100', '80', '25'],
        ['10', '—', '—'],
        ['—', '40', '—'],
      ],
    );
  }
  async function official() {
    const admin = await login('admin');
    const name = 'opportunity_' + crypto.randomUUID().slice(0, 8);
    const label = '在册商机' + name.slice(-8);
    const restricted = '受限商机' + name.slice(-8);
    const yaml = `version: "0.1"
semantic_model: {code: ${name}, model_ref: crm_opportunity_common, primary_entity: pid}
entities: [{name: pid, type: primary, field_ref: pid}]
dimensions: [{code: currency, type: categorical, field_ref: crm_opp_currency_code}]
measures: [{code: deals, agg: COUNT, expr: "*"}]
metrics:
  - {code: total, label: {zh-CN: "${label}"}, type: simple, type_params: {measure: deals}}
  - {code: protected_total, label: {zh-CN: "${restricted}"}, type: simple, type_params: {measure: deals}, required_permissions: [meta.semantic.publish]}
`;
    await post(admin, 'semantic/validate', { yaml });
    await post(admin, 'semantic/publish', { yaml, pluginCode: 'crm' });
    await grant(admin, 'crm_sales', ['meta.semantic.use']);
    writeFileSync(output + '/catalog.json', JSON.stringify({ label, restricted, name }));
    for (const role of ['sales', 'viewer']) {
      const page = await list(role, 'crm_opportunity_common');
      await ask(
        page,
        'S7-catalog-' + role,
        '当前商机页面有哪些可以直接使用的指标和已发布报表？',
        (hit, answer, scope, facts) => {
          assert.ok(!hit);
          const exposed = JSON.stringify([facts, answer]);
          assert.equal(exposed.includes(label), role === 'sales');
          assert.ok(!exposed.includes(restricted));
        },
      );
      await page.context().close();
    }
  }

  async function fx() {
    const admin = await login('admin');
    const mark = '币种' + Date.now().toString().slice(-7);
    const date = read('select current_date');
    const rate = '7.25';
    await post(admin, 'admin/exchange-rates', {
      baseCurrency: 'USD',
      targetCurrency: 'CNY',
      effectiveDate: date,
      rate: Number(rate),
    });
    const seller = await login('sales');
    for (const [currency, amount] of [
      ['USD', 120],
      ['CNY', 90],
      ['CNY', 10],
    ]) {
      await post(seller, 'meta/commands/execute/crm:create_opportunity', {
        clientRequestId: crypto.randomUUID(),
        payload: {
          crm_opp_name: mark + amount,
          crm_opp_account_id: config.account,
          crm_opp_currency_code: currency,
          crm_opp_expected_amount: amount,
        },
      });
    }
    await seller.context().close();
    const sql = `select crm_opp_currency_code as label,sum(crm_opp_expected_amount) as total from mt_crm_opportunity_common where tenant_id=${tenant} and crm_opp_name like '${mark}%' group by crm_opp_currency_code order by label`;
    const rows = JSON.parse(read('select json_agg(r) from (' + sql + ') r'));
    assert.deepEqual(rows, [
      { label: 'CNY', total: 100 },
      { label: 'USD', total: 120 },
    ]);
    writeFileSync(output + '/S7-currencies-oracle.json', JSON.stringify({ sql, rows }));
    const sales = await list('sales', 'crm_opportunity_common', mark);
    await ask(
      sales,
      'S7-currencies',
      '请按原币种分别统计当前商机列表的预期金额合计，不换算。',
      (hit, answer, scope) => {
        assert.equal(scope.keyword, mark);
        assert.deepEqual(
          hit?.rows,
          rows.map((r) => ({ group: r.label, values: [String(r.total)] })),
        );
      },
    );
    const prompt = '请按' + date + '的授权汇率把当前商机列表的预期金额折算为CNY，统计合计。';
    await ask(sales, 'S7-exchange-denied', prompt, (hit, answer, scope, facts) => {
      assert.ok(!hit && !JSON.stringify([facts, answer]).includes('970'));
    });
    const management = await list('admin', 'crm_opportunity_common', mark);
    await ask(management, 'S7-exchange', prompt, (hit, answer, scope) => {
      assert.equal(scope.keyword, mark);
      assert.deepEqual(hit?.rows, [{ group: '合计', values: ['970'] }]);
      assert.ok(hit.conditions.includes(date) && hit.conditions.includes(rate));
    });
  }
  return { repairV2, repairPeriod, official, fx };
}
