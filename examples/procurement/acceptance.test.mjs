import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { api, summarizeAndNotify } from './bridge.mjs';

test('purchase application with two roles, amounts, status and idempotent delivery', async () => {
  const { AURA_TEST_TENANT, AURA_API_URL, POFX_BUYER: buyer, POFX_REVIEWER: reviewer } = process.env;
  assert.equal(process.env.POFX_ALLOW_WRITE, 'yes');
  const client = api(AURA_API_URL, AURA_TEST_TENANT);
  const customer = await client.identify(buyer);
  const approver = await client.identify(reviewer);
  assert.ok(customer.includes('POFX.request.manage') && !customer.includes('POFX.request.approve'));
  assert.ok(approver.includes('POFX.request.approve') && !approver.includes('POFX.request.manage'));
  const run = randomUUID().slice(0, 8);
  const call = async (jwt, code, payload = {}, targetRecordPid, status = 200) =>
    (
      await client.request(
        jwt,
        '/api/meta/commands/execute/pofx:' + code,
        { payload, targetRecordPid },
        status,
      )
    )?.data?.recordPid;
  const supplier = await call(buyer, 'create_supplier', { pofx_supplier_name: 'Ink ' + run });
  assert.ok(supplier);
  const order = await call(buyer, 'create_request', { pofx_title: 'Purchase ' + run, pofx_vendor: supplier });
  assert.ok(order);
  const read = async () => (await client.rows(reviewer, 'request')).find((r) => r.pid === order);
  assert.equal((await read()).pofx_vendor_display, 'Ink ' + run);
  await call(buyer, 'submit_request', {}, order, 422);
  assert.equal((await read()).pofx_status, 'draft');
  for (const [name, qty, price] of [
    ['Ink', 3, 1.25],
    ['Paper', 2, 2.5],
  ]) {
    const pid = await call(buyer, 'create_line', {
      pofx_parent: order,
      pofx_item: name,
      pofx_quantity: qty,
      pofx_price: price,
    });
    const item = (await client.rows(buyer, 'line')).find((row) => row.pid === pid);
    assert.equal(Number(item.pofx_subtotal), qty * price);
    assert.equal(item.pofx_parent, order);
  }
  assert.equal(Number((await read()).pofx_total), 8.75);
  await call(buyer, 'submit_request', {}, order);
  const submitted = await read();
  assert.equal(submitted.pofx_status, 'submitted');
  await call(reviewer, 'create_supplier', { pofx_supplier_name: 'Forbidden ' + run }, undefined, 403);
  assert.ok(!(await client.rows(buyer, 'supplier')).some((r) => r.pofx_supplier_name === 'Forbidden ' + run));
  await call(buyer, 'approve_request', {}, order, 403);
  assert.deepEqual(await read(), submitted);
  await call(reviewer, 'reject_request', {}, order);
  assert.equal((await read()).pofx_status, 'rejected');
  await call(buyer, 'submit_request', {}, order);
  await call(reviewer, 'approve_request', {}, order);
  const approved = await read();
  assert.equal(approved.pofx_status, 'approved');
  await call(reviewer, 'approve_request', {}, order, 422);
  assert.deepEqual(await read(), approved);
  const deliveries = new Map(),
    secret = randomUUID();
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(401).end();
    let data = '';
    for await (const chunk of req) data += chunk;
    const key = req.headers['idempotency-key'];
    if (!key || (deliveries.has(key) && deliveries.get(key) !== data)) return res.writeHead(409).end();
    deliveries.set(key, data);
    res.writeHead(204).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const send = () =>
      summarizeAndNotify(client, reviewer, 'http://127.0.0.1:' + server.address().port, secret);
    const first = await send();
    assert.equal(first.delivered, deliveries.size);
    assert.deepEqual(await send(), first);
    assert.equal(deliveries.size, first.delivered);
    const events = [...deliveries.values()].map((v) => JSON.parse(v)).filter((e) => e.requestId === order);
    assert.deepEqual(events.map((e) => e.state).sort(), ['approved', 'rejected', 'submitted', 'submitted']);
    const comparable = (await client.rows(buyer, 'request')).filter((r) => r.pofx_status === 'approved');
    assert.deepEqual(first.summary.approved, {
      count: comparable.length,
      cents: comparable.reduce((n, r) => n + Math.round(100 * r.pofx_total), 0),
    });
    console.log('Approved synthetic purchase', run, 'with four notifications');
  } finally {
    server.close();
  }
});
