import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

export async function projection({ tenant, output, insert, login, list, ask, read }) {
  const p = process.env.AURA_SUPPLY_APP;
  assert.match(p, /^flow_[a-f0-9]{6}$/);
  const buyer = await login('buyer');
  const mark = '备料' + Date.now().toString().slice(-8);
  const create = (model, values) => insert(buyer, p, model, values);
  const date = (n) => read('select current_date+' + n);
  const item = (i) =>
    create('item', { subject: mark + i, available: 100, reserve: 20, unit: '件' });
  let seq = 10;
  const demand = (item_id, n, qty, stage = 'open') =>
    create('demand', { ticket: mark + seq++, item_id, due: date(n), qty, uom: '件', stage });
  const incoming = (product_id, n, pending, state = 'live') =>
    create('inbound', {
      receipt: mark + seq++,
      product_id,
      eta: date(n),
      pending,
      measure: '件',
      state,
    });
  const x = await item(0),
    y = await item(1),
    z = await item(2);
  await demand(x, 2, 60);
  await demand(x, 6, 150);
  await incoming(x, 4, 80);
  await incoming(x, 9, 100);
  await incoming(x, 1, 300, 'void');
  await demand(x, 14, 500);
  await demand(y, 3, 90);
  await demand(z, 2, 99, 'void');
  await incoming(z, 1, 200);
  await demand(z, 2, 150);
  // Independent SQL uses a calendar and correlated sums, no tool output or Java plan.
  const oracle = () =>
    JSON.parse(
      read(`with series as (
      select i.${p}_subject subject, d::date AS day, i.${p}_reserve floor,
      i.${p}_available + coalesce((select sum(b.${p}_pending) from mt_${p}_inbound b where b.tenant_id=i.tenant_id
         and b.${p}_product_id=i.pid and b.${p}_state='live' and b.${p}_eta between current_date and d),0)
      - coalesce((select sum(q.${p}_qty) from mt_${p}_demand q where q.tenant_id=i.tenant_id
         and q.${p}_item_id=i.pid and q.${p}_stage='open' and q.${p}_due<=d),0) closing
      from mt_${p}_item i cross join generate_series(current_date,current_date+13,'1 day') d
      where i.tenant_id=${tenant} and i.${p}_subject like '${mark}%')
      select coalesce(json_agg(r order by first,subject),'[]') from
      (select subject,min(day) AS first,min(closing) AS lowest,(array_agg(day order by closing,day))[1] AS worst,
      greatest(0,-min(closing)) gap,max(floor-closing) needed from series where closing<floor group by subject) r`),
    );
  const page = await list('buyer', p + '_item', mark, buyer);
  async function verify(id) {
    const expected = oracle();
    writeFileSync(output + '/' + id + '-oracle.json', JSON.stringify(expected));
    await ask(page, id, '未来两周会不会缺料？哪些订单可能受影响？', (hit, answer) => {
      assert.equal(hit?.scanned, 3);
      assert.equal(hit.count, expected.length);
      assert.deepEqual(
        hit.rows.map((r) => [r.group, r.values[0], ...r.values.slice(2, 5)]),
        expected.map((r) => [
          r.subject,
          r.first,
          r.worst + ' ' + r.lowest + '件',
          r.gap + '件',
          r.needed + '件',
        ]),
      );
      assert.ok(answer.includes('预计'));
      assert.ok(answer.includes(mark + '11'));
      assert.ok(answer.includes(id === 'S13' ? '预计缺30件' : '预计缺10件'));
      assert.ok(hit.rows.every((r) => !r.values[5].includes(mark + '17')));
      if (id === 'S13') {
        assert.deepEqual(
          expected.map((r) => r.gap),
          [0, 30],
        );
        assert.equal(hit.rows[1].values[5], date(6) + ' ' + mark + '11');
        assert.ok(hit.rows[0].values[5].includes('未见订单缺口'));
      } else
        assert.deepEqual(
          expected.map((r) => r.gap),
          [0, 10],
        );
    });
  }
  await verify('S13');
  await incoming(x, 5, 20);
  await verify('S13-recheck');
  const viewer = await login('viewer');
  const denied = await viewer.request.get('/api/dynamic/' + p + '_demand/list');
  assert.equal(denied.status(), 403);
  await expect(page.getByTestId('analysis-actions')).toHaveCount(0);
}
