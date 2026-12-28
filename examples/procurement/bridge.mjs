// The integration user needs read access only. Never forward its Aura token.
import assert from 'node:assert/strict';

export function api(origin, tenant) {
  assert.ok(origin && tenant && new URL(origin).origin === origin);
  assert.ok(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
  async function request(token, path, body, expected = 200) {
    assert.ok(token);
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const trace = response.headers.get('x-trace-id');
    assert.equal(response.status, expected, path + ' HTTP ' + response.status + ' trace ' + trace);
    const result = await response.json();
    if (expected === 200) assert.equal(String(result.code), '0', path + ' trace ' + trace);
    return result.data;
  }
  async function identify(token) {
    const result = await request(token, '/api/auth/me');
    assert.equal(String(result.user.tenantId), tenant);
    return result.permissions.permissionCodes;
  }
  async function rows(token, model) {
    const results = [];
    for (let page = 1; ; page++) {
      const data = await request(token, '/api/dynamic/pofx_' + model + '/list?pageSize=100&pageNum=' + page);
      results.push(...data.records);
      if (!data.hasNext) return results;
      assert.equal(data.page, page);
    }
  }
  return { request, identify, rows };
}

export async function summarizeAndNotify(client, token, endpoint, receiverToken) {
  await client.identify(token);
  const url = new URL(endpoint);
  assert.ok(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)),
  );
  assert.ok(receiverToken && token !== receiverToken);
  const orders = await client.rows(token, 'request');
  const summary = {};
  for (const { pofx_status: state, pofx_total: total } of orders) {
    assert.ok(['draft', 'submitted', 'approved', 'rejected'].includes(state));
    const bucket = (summary[state] ??= { count: 0, cents: 0 });
    bucket.count++;
    bucket.cents += Math.round(Number(total ?? 0) * 100);
    assert.ok(Number.isSafeInteger(bucket.cents));
  }
  const notices = await client.rows(token, 'notice');
  for (const event of notices) {
    assert.ok(event.pid && event.pofx_source);
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: 'Bearer ' + receiverToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': event.pid,
      },
      body: JSON.stringify({ requestId: event.pofx_source, state: event.pofx_event }),
    });
    assert.ok(response.ok, 'Notification rejected HTTP ' + response.status);
  }
  return { summary, delivered: notices.length };
}
