import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

async function exercise() {
  const {
    AURA_API_URL: origin,
    AURA_TEST_TENANT: tenant,
    AURA_TEST_AUTHOR: author,
    AURA_TEST_REVIEWER: reviewer,
  } = process.env;
  assert.ok(tenant && origin && author && new URL(origin).origin === origin);
  assert.ok(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
  async function request(jwt, path, body, status = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.equal(
      response.status,
      status,
      path + ' HTTP ' + response.status + ' trace ' + response.headers.get('x-trace-id'),
    );
    const result = await response.json();
    if (status === 200) assert.equal(String(result.code), '0');
    return result.data;
  }
  const execute = (token, cmd, payload = {}, targetRecordPid, status) =>
    request(
      token,
      'meta/commands/execute/' + encodeURIComponent(cmd.code),
      { payload, targetRecordPid },
      status,
    );
  async function identity(jwt, commands) {
    const me = await request(jwt, 'auth/me');
    assert.equal(String(me.user.tenantId), tenant);
    for (const c of commands)
      for (const p of c.permissions) assert.ok(me.permissions.permissionCodes.includes(p), 'Missing ' + p);
    return me;
  }
  const { flow, model, models } = fixture;
  const actor = await identity(author, flow ? [...models, flow.submit] : models);
  if (flow) {
    assert.ok(reviewer && author !== reviewer);
    const other = await identity(reviewer, [flow.approve, flow.reject].filter(Boolean));
    assert.ok(
      !flow.approve.permissions.some((p) => actor.permissions.permissionCodes.includes(p)),
      'Author must lack approval grants',
    );
    assert.ok(
      !flow.submit.permissions.some((p) => other.permissions.permissionCodes.includes(p)),
      'Reviewer must lack submit grants',
    );
  }
  const records = new Map();
  async function read(code, pid, token = author) {
    for (let page = 1; ; page++) {
      const data = await request(
        token,
        'dynamic/' + encodeURIComponent(code) + '/list?pageSize=100&pageNum=' + page,
      );
      const row = data.records.find((r) => r.pid === pid);
      if (row) return row;
      assert.ok(data.hasNext && data.page === page, 'Missing ' + code);
    }
  }
  async function insert(spec) {
    const payload = Object.fromEntries(
      spec.fields.map((f) => [
        f.code,
        f.ref ? records.get(f.ref).pid : (f.value ?? randomUUID().slice(0, f.length)),
      ]),
    );
    const pid = (await execute(author, spec, payload)).data.recordPid;
    assert.ok(pid);
    const saved = await read(spec.model, pid);
    for (const f of spec.fields) {
      if (typeof f.value === 'number') assert.equal(Number(saved[f.code]), payload[f.code]);
      else assert.equal(saved[f.code], payload[f.code]);
      if (f.ref && f.label && saved[f.code + '_display'] != null)
        assert.equal(saved[f.code + '_display'], records.get(f.ref)[f.label]);
    }
    records.set(spec.model, saved);
    return saved;
  }
  for (const spec of models) {
    if (flow?.children.some((c) => c.model === spec.model)) continue;
    await insert(spec);
  }
  const root = records.get(model);
  if (flow) {
    const { submit, approve, reject, children, state } = flow;
    const current = () => read(model, root.pid, reviewer);
    assert.equal(root[state], flow.initial);
    if (children.length) {
      await execute(author, submit, {}, root.pid, 422);
      assert.equal((await current())[state], flow.initial);
    }
    for (const child of children) {
      const totals = new Map();
      for (let i = 0; i < child.count; i++) {
        const line = await insert(models.find((s) => s.model === child.model));
        for (const sum of child.sums) {
          const expected = Number(line[sum.factors[0]]) * Number(line[sum.factors[1]]);
          assert.equal(Number(line[sum.subtotal]), expected);
          totals.set(sum.total, (totals.get(sum.total) ?? 0) + expected);
        }
      }
      for (const [key, value] of totals) assert.equal(Number((await current())[key]), value);
    }
    for (const [jwt, cmd, status] of [
      [author, submit, 200],
      [author, approve, 403],
      ...(reject
        ? [
            [reviewer, reject, 200],
            [author, submit, 200],
          ]
        : []),
      [reviewer, approve, 200],
      [reviewer, approve, 422],
    ]) {
      const before = await current();
      await execute(jwt, cmd, {}, root.pid, status);
      if (status === 200) assert.equal((await current())[state], cmd.to);
      else assert.deepEqual(await current(), before);
    }
  }
  return root;
}
