// API-driven reference application. Business identities never receive the installer token.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { api } from './bridge.mjs';

export async function withActors(ns, run) {
  const { AURA_TEST_TENANT: tenant, AURA_API_URL: origin, AURA_TOKEN: admin } = process.env;
  assert.equal(process.env.AURA_PROCUREMENT_WRITE, 'yes');
  const client = api(origin, tenant);
  await client.identify(admin);
  const members = [],
    actors = {};
  try {
    for (const role of ['buyer', 'reviewer', 'director', 'warehouse', 'quality', 'finance', 'cashier']) {
      const account = {
        email: randomUUID() + '@fixture.test',
        name: 'Fixture ' + role,
        password: randomUUID() + 'aA!5',
      };
      const member = await client.request(admin, '/api/meta/commands/execute/admin:create_member', {
        payload: { ...account, roleCodes: [ns + '_' + role] },
      });
      assert.ok(member.data.memberPid);
      members.push(member.data.memberPid);
      const login = await fetch(origin + '/api/auth/login', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account),
      });
      assert.equal(login.status, 200);
      const token = (await login.json()).data.jwt;
      await client.identify(token);
      actors[role] = token;
    }
    return await run(client, actors);
  } finally {
    const cleanup = await Promise.allSettled(
      members.map(async (pid) => {
        await client.request(admin, '/api/meta/commands/execute/admin:suspend_member', {
          targetRecordPid: pid,
          data: { reason: 'Procurement rehearsal completed' },
        });
        assert.equal((await client.request(admin, '/api/tenant/members/' + pid)).status, 'suspended');
      }),
    );
    assert.ok(
      cleanup.every((r) => r.status === 'fulfilled'),
      'Review fixture members',
    );
  }
}

export async function evaluate(
  client,
  actor,
  manifest,
  total,
  elapsed,
  expected = 200,
  version = manifest.version,
) {
  const { namespace: ns, pluginId } = manifest;
  const path = '/api/plugins/' + pluginId;
  const facts = { [ns + '_total']: total };
  const start = Date.parse('2026-01-01T00:00:00Z');
  const body = {
    version,
    facts,
    startedAt: new Date(start).toISOString(),
    asOf: new Date(start + elapsed * 60000).toISOString(),
  };
  const sla = await client.request(actor, path + '/sla/' + ns + '_review_deadline/evaluate', body, expected);
  if (expected !== 200) return;
  const route = await client.request(actor, path + '/rules/' + ns + '_route/evaluate', { version, facts });
  assert.equal(route.version, version);
  assert.equal(sla.version, version);
  return { route: route.value, ...sla };
}

export async function purchaseCycle(client, actors, manifest) {
  const ns = manifest.namespace;
  const key = (name) => ns + '_' + name;
  const payload = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [key(k), v]));
  const run = randomUUID().slice(0, 8);
  const call = async (role, command, values = {}, targetRecordPid, status = 200) => {
    const res = await client.request(
      actors[role],
      '/api/meta/commands/execute/' + ns + ':' + command,
      { payload: payload(values), targetRecordPid },
      status,
    );
    return res?.data?.recordPid;
  };
  async function rows(model, role = 'buyer') {
    const results = [];
    for (let page = 1; ; page++) {
      const d = await client.request(
        actors[role],
        '/api/dynamic/' + key(model) + '/list?pageNum=' + page + '&pageSize=100',
      );
      results.push(...d.records);
      if (!d.hasNext) return results;
      assert.equal(d.page, page);
    }
  }
  async function read(model, pid, role) {
    const r = (await rows(model, role)).find((x) => x.pid === pid);
    assert.ok(r, 'Missing ' + model);
    return r;
  }
  async function create(role, model, values) {
    const input = { ...values };
    if (!['supplier', 'request', 'line'].includes(model))
      input[model + '_no'] = model + '-' + randomUUID().slice(0, 8);
    const pid = await call(role, 'create_' + model, input);
    assert.ok(pid);
    const r = await read(model, pid);
    for (const [k, v] of Object.entries(payload(input)))
      assert.equal(typeof v === 'number' ? Number(r[k]) : r[k], v, k);
    return pid;
  }
  const vendor = await create('buyer', 'supplier', { supplier_name: 'Supply ' + run });
  const request = await create('buyer', 'request', { title: 'Stock ' + run, vendor });
  await call('buyer', 'submit_request', {}, request, 422);
  const quantity = 10,
    price = 2000,
    sku = 'Paper-' + run;
  const line = await create('buyer', 'line', { item: sku, parent: request, quantity, price: price / 100 });
  const amount = Number((await read('request', request))[key('total')]);
  assert.equal(amount, 200);
  assert.equal(Number((await read('line', line))[key('subtotal')]), amount);
  await call('buyer', 'submit_request', {}, request);
  const policy = await evaluate(client, actors.reviewer, manifest, amount, 35);
  assert.equal(policy.route, 'director');
  await call('director', 'approve_request', {}, request, 422);
  await call('reviewer', 'review_request', {}, request);
  const reviewed = await read('request', request);
  assert.equal(reviewed[key('status')], 'reviewed');
  await call('reviewer', 'approve_request', {}, request, 403);
  assert.deepEqual(await read('request', request), reviewed);
  await call(policy.route, 'approve_request', {}, request);
  assert.equal((await read('request', request))[key('status')], 'approved');
  const order = await create('buyer', 'order', { origin: request, units: quantity, unit_cents: price });
  for (const [arrived, rejected] of [
    [6, 1],
    [4, 0],
  ]) {
    const batch = await create('warehouse', 'receipt', { purchase: order, arrived });
    const accepted = arrived - rejected;
    const inspection = await create('quality', 'inspection', { batch, accepted, rejected });
    if (rejected) await create('warehouse', 'return', { failed: inspection, returned: rejected });
    await create('warehouse', 'stock', { passed: inspection, sku, inbound: accepted });
  }
  const related = async (model, field, ids) =>
    (await rows(model, 'finance')).filter((r) => ids.includes(r[key(field)]));
  const ids = (items) => items.map((r) => r.pid);
  const sum = (items, field) => items.reduce((n, r) => n + Number(r[key(field)]), 0);
  const deliveries = await related('receipt', 'purchase', [order]);
  const inspections = await related('inspection', 'batch', ids(deliveries));
  const returns = await related('return', 'failed', ids(inspections));
  const movements = await related('stock', 'passed', ids(inspections));
  const onHand = sum(movements, 'inbound'),
    returned = sum(returns, 'returned');
  assert.equal(deliveries.length, 2);
  assert.equal(inspections.length, 2);
  assert.equal(movements.length, 2);
  assert.equal(sum(deliveries, 'arrived'), quantity);
  assert.equal(sum(inspections, 'accepted'), onHand);
  assert.equal(sum(inspections, 'rejected'), returned);
  assert.equal(onHand + returned, quantity);
  assert.equal(onHand, 9);
  const cents = onHand * Number((await read('order', order))[key('unit_cents')]);
  const bill = await create('finance', 'bill', { source_order: order, due_cents: cents });
  const payment = await create('finance', 'payment', { debt: bill, pay_cents: cents });
  await call('cashier', 'pay', {}, payment, 422);
  await call('finance', 'approve_payment', {}, payment, 403);
  await call('director', 'approve_payment', {}, payment);
  assert.equal((await read('payment', payment))[key('pay_state')], 'approved');
  await call('cashier', 'pay', {}, payment);
  const paid = await read('payment', payment, 'finance');
  assert.equal(paid[key('pay_state')], 'paid');
  await call('cashier', 'pay', {}, payment, 422);
  assert.deepEqual(await read('payment', payment, 'finance'), paid);
  const paidCents = Number(paid[key('pay_cents')]);
  assert.equal(paidCents, 18000);
  const report = {
    ordered: quantity,
    received: sum(deliveries, 'arrived'),
    returned,
    onHand,
    paidCents,
    outstandingCents: Number((await read('bill', bill))[key('due_cents')]) - paidCents,
  };
  assert.equal(report.outstandingCents, 0);
  await deliver({ payment, order, ...report });
  return report;
}

// A separate HTTP application receives only a projection and a receiver-specific token.
async function deliver(event) {
  const secret = randomUUID(),
    ledger = new Map();
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(401).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const key = req.headers['idempotency-key'];
    if (!key || (ledger.has(key) && ledger.get(key) !== body)) return res.writeHead(409).end();
    ledger.set(key, body);
    res.writeHead(204).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const [value, status] of [
      [event, 204],
      [event, 204],
      [{ ...event, paidCents: 0 }, 409],
    ]) {
      const response = await fetch('http://127.0.0.1:' + server.address().port, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: 'Bearer ' + secret,
          'Idempotency-Key': event.payment,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(value),
      });
      assert.equal(response.status, status);
    }
    assert.equal(ledger.size, 1);
    assert.deepEqual(JSON.parse(ledger.get(event.payment)), event);
  } finally {
    server.close();
  }
}
