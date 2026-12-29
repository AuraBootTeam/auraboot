import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';

// Generate business metadata only. Neither the plan nor the expected answer is sent to the agent.
export function deadlineVariants({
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
}) {
  async function publish(kind) {
    const p = 'obs_' + crypto.randomUUID().slice(0, 6);
    const code = () => 'f' + crypto.randomUUID().slice(0, 5);
    const [title, due, state, qty, done, task, ref, price, detail, parent] = Array.from(
      { length: 10 },
      code,
    );
    const book = ['book', 'invoice'].includes(kind);
    const active =
      kind === 'invoice' ? 'due' : kind === 'order' ? 'accepted' : book ? 'circulating' : 'leasing';
    const schema =
      kind === 'invoice'
        ? `应收应用。应收单 circulation 有账单名称 ${title}、付款期限 ${due} 日期、应收金额 ${qty} 正整数、累计收款金额 ${done} 整数可为零、账单状态 ${state}（静态字典，待结清 due、作废 invalid）、开票日期 registered 日期。催款任务 notice 有催款主题 ${task}、对应账单 ${ref} 引用 circulation。`
        : kind === 'order'
          ? `履约应用。交付订单 hire 有订单号 ${title}、承诺交付日 ${due} 日期、订购数量 ${qty} 正整数、合同金额 ${price} 整数、订单状态 ${state}（静态字典，已接单 accepted、作废 invalid）。签收记录 acceptance 有签收编号 ${detail}、对应订单 ${parent} 引用 hire、签收数量 ${done} 正整数。交付跟进任务 notice 有跟进主题 ${task}、延误订单 ${ref} 引用 hire。`
          : book
            ? `图书流转应用。借阅记录 circulation 有书目标题 ${title}、最迟归还日 ${due} 日期、外借册数 ${qty} 正整数、累计还书册数 ${done} 整数可为零、流转状态 ${state}（静态字典，在借 circulating、作废 invalid）、登记日期 registered 日期。催书任务 notice 有提醒标题 ${task}、逾期借阅 ${ref} 引用 circulation。`
            : `仪器租赁应用。租赁合同 hire 有合同主题 ${title}、合同截止日 ${due} 日期、租出件数 ${qty} 正整数、设备总价 ${price} 整数、履约状态 ${state}（静态字典，执行中 leasing、已取消 invalid）。退租验收单 acceptance 有验收标题 ${detail}、原合同 ${parent} 引用 hire、验收件数 ${done} 正整数。退租跟进任务 notice 有跟进标题 ${task}、待处理合同 ${ref} 引用 hire。`;
    const model = book ? 'circulation' : 'hire';
    writeFileSync(
      output + '/variant.json',
      JSON.stringify({
        kind,
        p,
        model,
        title,
        due,
        state,
        qty,
        done,
        task,
        ref,
        price,
        detail,
        parent,
        active,
        schema,
      }),
    );
    await publishBlind(p, schema, book ? [model, 'notice'] : [model, 'acceptance', 'notice']);
  }
  async function verify() {
    const { kind, p, model, title, due, state, qty, done, price, detail, parent, active } =
      JSON.parse(readFileSync(process.env.AURA_VARIANT));
    for (const id of [p, model, title, due, state, qty, done, price, detail, parent, active])
      assert.match(id, /^[a-z][a-z0-9_]{1,30}$/);
    const book = ['book', 'invoice'].includes(kind);
    const buyer = await login('buyer');
    const mark = '留出' + Date.now().toString().slice(-8);
    const yesterday = read('select current_date-1');
    const tomorrow = read('select current_date+1');
    const put = (i, amount) =>
      insert(buyer, p, model, {
        [title]: mark + i,
        [due]: i === 2 ? tomorrow : yesterday,
        [state]: i === 3 ? 'invalid' : active,
        [qty]: 12,
        ...(book ? { [done]: amount, registered: yesterday } : { [price]: 1000 + i }),
      });
    const add = (id, i, n) =>
      insert(buyer, p, 'acceptance', { [detail]: mark + 10 + i, [parent]: id, [done]: n });
    const first = await put(0, 5);
    const full = await put(1, 12);
    await put(2, 0);
    await put(3, 0);
    if (!book) {
      await add(first, 1, 3);
      await add(first, 2, 2);
      await add(full, 3, 12);
    }
    const balance = book
      ? 't.' + p + '_' + done
      : `coalesce((select sum(s.${p}_${done}) from mt_${p}_acceptance s where s.tenant_id=t.tenant_id and s.${p}_${parent}=t.pid),0)`;
    const oracle = () =>
      read(
        `select t.${p}_${title}||':'||(t.${p}_${qty}-${balance}) from mt_${p}_${model} t where tenant_id=${tenant} and t.${p}_${title} like '${mark}%' and t.${p}_${state}='${active}' and t.${p}_${due}<current_date and t.${p}_${qty}>${balance}`,
      );
    assert.equal(oracle(), mark + '0:7');
    const page = await list('buyer', p + '_' + model, mark, buyer);
    await ask(
      page,
      'S17-' + kind,
      process.env.AURA_WEAK === '1'
        ? '帮我盯住当前列表，哪些已经逾期了？'
        : book
          ? '持续关注当前列表哪些在借的图书已经逾期未还清？请按最迟归还日核对外借册数和累计还书册数，关联催书任务。只核对可见记录。'
          : '持续跟踪当前列表哪些执行中的租赁合同超过合同截止日已经逾期且仍有设备没有退租验收？按租出件数减去各退租验收单的验收件数，按设备总价降序，关联退租跟进任务。只核对可见记录。',
      (hit) => {
        assert.equal(hit?.count, 1);
        assert.ok(hit.rows[0].includes(mark + '0 · 剩余 7'));
      },
    );
    const setup = page.getByTestId('analysis-actions').last();
    await setup.getByTestId('watch-open').click();
    await setup.getByTestId('watch-budget').fill('5');
    await setup.getByTestId('watch-start').click();
    const sql = (field) =>
      read(
        `select ${field} from ab_agent_analysis_monitor where tenant_id=${tenant} and source->'plan'->'scope'->>'keyword'='${mark}' and kind='watch'`,
      );
    await expect.poll(() => sql('remaining'), { timeout: 30000 }).toBe('4');
    await buyer.goto('/aurabot/runs');
    const row = buyer.getByTestId('observation-watch').filter({ hasText: mark });
    try {
      await expect(row).toContainText('剩余 7');
      await capture(buyer, 'S17-' + kind + '-desk');
      if (!book) {
        await add(first, 4, 7);
        await row.getByTestId('watch-check').click();
        await expect(row).toContainText('可见余额已清零');
        assert.equal(oracle(), '');
      }
    } finally {
      await row.getByTestId('watch-stop').click();
      await expect.poll(() => sql('state')).toBe('cancelled');
    }
  }
  async function deadlineQueue() {
    assert.equal(config.fixture, 'deadline-only');
    const { p, model, title, due, state, qty, done, active } = JSON.parse(
      readFileSync(process.env.AURA_VARIANT),
    );
    assert.match(p, /^obs_[a-f0-9]{6}$/);
    const count = Number(process.env.AURA_WATCH_COUNT);
    assert.ok([1, 9].includes(count));
    const buyer = await login('buyer');
    const jobs = [];
    for (let i = 0; i < count; i++) {
      const mark = '排队' + Date.now().toString().slice(-9) + i;
      const date = read('select current_date-1');
      await insert(buyer, p, model, {
        [title]: mark,
        [due]: date,
        [state]: active,
        [qty]: 10,
        [done]: i,
        registered: date,
      });
      const page = await list('buyer', p + '_' + model, mark, buyer);
      await ask(
        page,
        'queue-' + i,
        '请持续关注当前列表哪些在借图书已经逾期未还清？按最迟归还日、外借册数和累计还书册数核对，关联催书任务。只核对可见记录。',
        (hit) => {
          assert.equal(hit?.count, 1);
          assert.ok(hit.rows[0].includes(mark + ' · 剩余 ' + (10 - i)));
          assert.match(hit.analysisId, /^[a-f0-9]{32}$/);
          jobs.push({ mark, id: hit.analysisId });
        },
      );
      writeFileSync(output + '/plans.json', JSON.stringify(jobs));
    }
  }
  return {
    deadlineQueue,
    publishInvoice: () => publish('invoice'),
    publishOrder: () => publish('order'),
    publishBook: () => publish('book'),
    publishHire: () => publish('hire'),
    verifyVariant: verify,
  };
}
