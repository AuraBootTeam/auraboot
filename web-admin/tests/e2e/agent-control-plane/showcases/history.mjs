import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

export function revisions({ login, list, ask, tenant, originHeaders, read, oracle, output }) {
  return async function history() {
    const mark = '追问' + Date.now().toString().slice(-7);
    const sales = await login('sales');
    async function cmd(code, payload) {
      const res = await sales.request.post('/api/meta/commands/execute/crm:' + code, {
        headers: originHeaders,
        data: { clientRequestId: crypto.randomUUID(), payload },
      });
      const result = await res.json();
      assert.equal(result.code, '0', result.message);
    }
    async function opportunity(account, amount) {
      await cmd('create_opportunity', {
        crm_opp_name: mark + amount,
        crm_opp_account_id: account,
        crm_opp_expected_amount: amount,
        crm_opp_currency_code: 'CNY',
      });
    }
    const accounts = [];
    for (const [suffix, rating, amount] of [
      ['一', 'A', 310],
      ['二', 'A', 260],
      ['三', 'B', 130],
    ]) {
      const title = mark + suffix;
      await cmd('create_account', { crm_acc_name: title, crm_acc_rating: rating });
      const pid = read(
        `select pid from mt_crm_account_common where tenant_id=${tenant} and crm_acc_name='${title}'`,
      );
      assert.match(pid, /^[A-Z0-9]{26}$/);
      accounts.push(pid);
      await opportunity(pid, amount);
    }
    const page = await list('admin', 'crm_account_common', mark);
    function expected(id, each = false, onlyA = false) {
      const by = each ? 'c.crm_acc_name' : "c.crm_acc_rating||'级'";
      const data = oracle(
        id,
        `select ${by} as label, trim_scale(sum(o.crm_opp_expected_amount))::text as total from mt_crm_account_common c join mt_crm_opportunity_common o on o.tenant_id=c.tenant_id and o.crm_opp_account_id=c.pid where c.tenant_id=${tenant} and c.crm_acc_name like '${mark}%' ${onlyA ? "and c.crm_acc_rating='A'" : ''} group by 1 order by 1`,
      );
      return data.map((r) => ({ group: r.label, values: [r.total] }));
    }
    async function turn(id, message, rows) {
      let receipt;
      await ask(page, id, message, (hit, answer, scope) => {
        assert.equal(scope.keyword, mark);
        assert.deepEqual(hit?.rows, rows);
        assert.match(hit.analysisId, /^[a-f0-9]{32}$/);
        receipt = hit;
      });
      return receipt;
    }
    const groups = expected('R1');
    const first = await turn(
      'R1',
      '按当前列表的客户评级分组，分别统计关联商机的预期金额合计。',
      groups,
    );
    const href = '/api/ai/aurabot/analysis/' + first.analysisId + '/download';
    assert.equal((await sales.request.get(href)).status(), 404);
    assert.ok(first.downloadable);
    const saving = page.waitForEvent('download', { timeout: 12000 });
    await page.getByTestId('analysis-download').last().click();
    const file = output + '/R1.xlsx';
    await (await saving).saveAs(file);
    const workbook = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          'import openpyxl,sys,json;print(json.dumps(list(openpyxl.load_workbook(sys.argv[1],read_only=True).active.values)))',
          file,
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.deepEqual(workbook, [
      [first.dimension, ...first.columns],
      ...groups.map((r) => [r.group, ...r.values]),
    ]);
    const drill = await turn(
      'R2',
      '在刚才的结果中下钻到「A级」组，列出这组各客户的金额。',
      expected('R2', true, true),
    );
    assert.equal(drill.previousId, first.analysisId);
    await turn('R3', '回到上一步。', groups);
    const filtered = await turn(
      'R4',
      '在此基础上增加一个条件，只看评级为A级的客户。',
      expected('R4', false, true),
    );
    const old = await turn('R5', '查看刚才的结果，显示历史结果。', filtered.rows);
    assert.equal(old.analysisId, filtered.analysisId);
    const original = await turn('R8', '请查看第' + first.sequence + '次分析的历史结果。', groups);
    assert.equal(original.analysisId, first.analysisId);
    await opportunity(accounts[0], 41);
    assert.equal((await page.request.get(href)).status(), 404);
    await ask(page, 'R6', '查看刚才的结果，显示历史结果。', (hit, answer) => {
      assert.ok(!hit && !answer.includes('570') && answer.includes('重新核算'));
    });
    await turn('R7', '对刚才的结果重新核算。', expected('R7', false, true));
  };
}
