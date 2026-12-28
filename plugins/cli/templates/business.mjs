import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

test('business suite ' + suite.plugin, async () => {
  const {
    AURA_API_URL: origin,
    AURA_TEST_TENANT: tenant,
    AURA_REPLAY_TENANT: second,
    AURA_REPLAY_TOKEN: other,
  } = process.env;
  assert.ok(tenant && second && tenant !== second && other && new URL(origin).origin === origin);
  assert.ok(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
  const actors = JSON.parse(process.env.AURA_TEST_ACTORS);
  const counts = {
    routes: 0,
    tenantChecks: 0,
    cascaded: 0,
    scoped: 0,
    aggregates: 0,
    blocked: 0,
    created: 0,
    denied: 0,
    readChecks: 0,
    transitions: 0,
    races: 0,
    stale: 0,
    replays: 0,
    rollback: 0,
    fields: 0,
    deleted: 0,
  };
  async function request(token, path, body, status = [200]) {
    assert.ok(token);
    const res = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    assert.ok(
      status.includes(res.status),
      path + ' expected ' + status + ' got ' + res.status + ' trace ' + res.headers.get('x-trace-id'),
    );
    if (res.status === 400 && path.startsWith('dynamic/')) {
      const failure = await res.json();
      assert.equal(failure.context, 'Model not found: ' + path.split('/')[1]);
      assert.equal(failure.data, null);
    }
    if (res.status !== 200)
      return {
        status: res.status,
        context: res.status === 400 && !path.startsWith('dynamic/') ? (await res.json()).context : undefined,
      };
    const json = await res.json();
    assert.equal(String(json.code), '0', path);
    return { status: 200, data: json.data };
  }
  const ids = new Set();
  for (const role of suite.roles) {
    const {
      data: { user, permissions },
    } = await request(actors[role], 'auth/me');
    assert.equal(String(user.tenantId), tenant);
    for (const code of new Set(Object.values(suite.grants).flat())) {
      assert.equal(
        permissions.permissionCodes.includes(code),
        suite.grants[role].includes(code),
        'Unexpected grant for ' + role + ' ' + code,
      );
    }
    const id = user.pid ?? user.userPid ?? user.id;
    assert.ok(id && !ids.has(id), 'Expected distinct actors');
    ids.add(id);
  }
  assert.equal(String((await request(other, 'auth/me')).data.user.tenantId), second);
  const live = new Map(),
    run = randomUUID().replaceAll('-', '').slice(0, 8);
  const list = (r, page = 1) => 'dynamic/' + r.model + '/list?pageSize=100&pageNum=' + page;
  async function rows(r, role = r.create.role) {
    const all = [];
    for (let page = 1; ; page++) {
      const { data } = await request(actors[role], list(r, page));
      all.push(...data.records);
      if (!data.hasNext) return all;
      assert.equal(data.page, page);
    }
  }
  const pid = (r) => live.get(r.id)?.pid;
  async function read(r) {
    const row = (await rows(r)).find((x) => x.pid === pid(r));
    assert.ok(row, 'Missing ' + r.id);
    assert.equal(row[r.generated[0]], live.get(r.id).marker);
    return row;
  }
  const version = (row) => {
    const v = row.row_version ?? row.rowVersion;
    assert.ok(Number.isInteger(v), 'Missing row version');
    return v;
  };
  const call = (c, body, status, role = c.role) =>
    request(actors[role], 'meta/commands/execute/' + encodeURIComponent(c.code), body, status);
  const denied = new Set();
  async function negatives(c, body) {
    if (denied.has(c.code)) return;
    for (const role of suite.roles.filter((x) => x !== c.role)) {
      await call(c, body, [403], role);
      counts.denied++;
    }
    denied.add(c.code);
  }
  async function remove(r) {
    if (!live.has(r.id)) return;
    const row = await read(r);
    await call(r.remove, { targetRecordPid: row.pid, payload: {} });
    assert.ok(!(await rows(r)).some((x) => x.pid === row.pid));
    live.delete(r.id);
    counts.deleted++;
  }
  async function checkRoute(r, row) {
    const { rule, branches, fact, input } = r.route;
    const decision = await request(
      actors[r.create.role],
      'plugins/' + encodeURIComponent(suite.plugin) + '/rules/' + encodeURIComponent(rule) + '/evaluate',
      { version: suite.version, facts: { [fact]: Number(row[input]) } },
    );
    assert.equal(branches[decision.data.value], r.path[0].code);
  }

  async function execute() {
    // Detect stale versions and invalid branch assumptions before fixture creation.
    for (const r of suite.rows) if (r.route) await checkRoute(r, r.values);

    const checked = new Set(),
      deltas = new Map();
    for (const [i, r] of suite.rows.entries()) {
      const marker = run + String(i).padStart(4, '0');
      const payload = { ...r.values };
      for (const k of r.generated) payload[k] = marker;
      for (const [k, id] of Object.entries(r.refs)) {
        assert.ok(live.has(id));
        payload[k] = live.get(id).pid;
      }
      const body = { payload, clientRequestId: randomUUID() };
      if (!checked.has(r.model)) {
        await negatives(r.create, { payload });
        assert.ok(!(await rows(r)).some((x) => x[r.generated[0]] === marker));
        await request(other, list(r), undefined, [400, 403, 404]);
        counts.tenantChecks++;
      }
      if (r.protectedField) payload[r.protectedField] = r.path.at(-1).to;
      const created = await call(r.create, body);
      const record = created.data?.data?.recordPid;
      assert.ok(record, 'Missing create PID');
      live.set(r.id, { pid: record, marker });
      counts.created++;
      if (r.replay) {
        const repeat = await call(r.create, body);
        assert.equal(repeat.data?.data?.recordPid, record);
        assert.equal((await rows(r)).filter((x) => x[r.generated[0]] === marker).length, 1);
        await call(r.create, { ...body, payload: { ...payload, [r.generated[0]]: marker + 'x' } }, [409]);
        counts.replays++;
      }
      let row = await read(r);
      for (const [k, v] of Object.entries({ ...payload, ...r.fixed }))
        assert.equal(typeof v === 'number' ? Number(row[k]) : row[k], v, k);
      if (r.protectedField) counts.fields++;
      if (!checked.has(r.model)) {
        for (const role of suite.roles) {
          if (r.scopes.includes(role) && role !== r.create.role) {
            assert.ok(!(await rows(r, role)).some((x) => x.pid === record), role + ' read outside scope');
            counts.scoped++;
          } else if (r.readers.includes(role))
            assert.ok(
              (await rows(r, role)).some((x) => x.pid === record),
              role + ' missing ' + r.id,
            );
          else await request(actors[role], list(r), undefined, [403]);
          counts.readChecks++;
        }
        await negatives(r.remove, { targetRecordPid: record, payload: {} });
        checked.add(r.model);
      }
      const target = { targetRecordPid: record, payload: {} };
      if (r.route) {
        await checkRoute(r, row);
        counts.routes++;
      }
      if (r.rollback) {
        const snapshots = async () =>
          Promise.all(
            r.rollbackModels.map(async (m) =>
              (await rows(suite.rows.find((x) => x.model === m))).map((x) => x.pid).sort(),
            ),
          );
        const before = await snapshots();
        const fault = await call(r.rollback, target, [400]);
        assert.ok(
          r.rollbackModels.some((m) =>
            JSON.stringify(fault.context ?? '').includes('Side effect failed: create ' + m),
          ),
          'Expected a post-write side effect failure',
        );
        assert.deepEqual(await snapshots(), before);
        assert.deepEqual(await read(r), row);
        counts.rollback++;
      }
      const initial = r.stale ? version(row) : null;
      for (const step of r.path) {
        await negatives(step, target);
        assert.deepEqual(await read(r), row);
        const previous = version(row);
        await call(step, target);
        row = await read(r);
        assert.equal(row[step.state], step.to);
        deltas.set(step.code, version(row) - previous);
        for (const invalid of step.invalid) {
          await call(invalid, target, [422]);
          assert.deepEqual(await read(r), row);
          counts.blocked++;
        }
        counts.transitions++;
      }
      if (r.stale) {
        assert.ok(version(row) > initial);
        await call(r.stale, { ...target, expectedVersion: initial }, [409]);
        assert.deepEqual(await read(r), row);
        counts.stale++;
      }
      if (r.race.length) {
        const v = version(row);
        const results = await Promise.allSettled(
          r.race.map((c) =>
            call(c, { ...target, expectedVersion: v, clientRequestId: randomUUID() }, [200, 409]),
          ),
        );
        const statuses = results.map((x) => {
          if (x.status === 'rejected') throw x.reason;
          return x.value.status;
        });
        assert.deepEqual([...statuses].sort(), [200, 409]);
        const winner = r.race[statuses.indexOf(200)];
        row = await read(r);
        assert.equal(row[winner.state], winner.to);
        assert.ok(deltas.get(winner.code) > 0, 'Run each contender serially first');
        assert.equal(version(row), v + deltas.get(winner.code));
        counts.races++;
      }
    }
    for (const check of suite.checks) {
      const value = (await read(suite.rows.find((r) => r.id === check.row)))[check.field];
      assert.equal(
        typeof check.value === 'number' ? Number(value) : value,
        check.value,
        'Readback mismatch for ' + check.row + '.' + check.field,
      );
    }
    const control = suite.rows.find((r) => r.id === suite.control);
    const before = await read(control);
    for (const r of [...suite.rows].reverse())
      if (suite.tree.includes(r.id)) {
        await remove(r);
        for (const agg of r.aggregates) {
          const parent = suite.rows.find((x) => x.id === r.refs[agg.parentFk]);
          const children = (await rows(r)).filter((x) => x[agg.parentFk] === pid(parent));
          const sum = children.reduce((n, x) => n + Number(x[agg.childField]), 0);
          assert.equal(Number((await read(parent))[agg.parentField]), sum);
          counts.aggregates++;
        }
      }
    if (suite.native.length) {
      const [root, ...children] = suite.native.map((id) => suite.rows.find((r) => r.id === id));
      for (const child of children) await read(child);
      await remove(root);
      for (const child of children) {
        assert.ok(!(await rows(child)).some((x) => x.pid === pid(child)), 'Native cascade left ' + child.id);
        live.delete(child.id);
        counts.cascaded++;
      }
    }
    assert.deepEqual(await read(control), before);
  }
  try {
    await execute();
  } finally {
    const errors = [];
    for (const r of [...suite.rows].reverse())
      if (live.has(r.id)) {
        try {
          await remove(r);
        } catch (e) {
          errors.push(e);
        }
      }
    if (errors.length) throw new AggregateError(errors, 'Cleanup failed for ' + [...live.keys()].join(','));
    console.log(JSON.stringify({ run, ...counts, remaining: live.size }));
  }
});
