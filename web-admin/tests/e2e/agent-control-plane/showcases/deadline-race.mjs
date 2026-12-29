import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { baseURL, database, tenants, output } = load(process.argv[2]);
assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(database, /^auraboot_\d+$/);
assert.equal(tenants.length, 2);
assert.notEqual(tenants[0].id, tenants[1].id);
const b = await chromium.launch();
const active = [];
const headers = { Origin: baseURL, Referer: baseURL + '/aurabot/runs' };
try {
  for (const [i, t] of tenants.entries()) {
    assert.match(t.id, /^\d+$/);
    t.jobs = load(t.plans);
    assert.equal(t.jobs.length, i ? 1 : 9);
    const context = await b.newContext({ baseURL, storageState: t.login });
    const me = await (await context.request.get('/api/auth/me')).json();
    assert.equal(String(me.data?.user?.tenantId), t.id);
    t.call = async (data) => {
      const r = await context.request.post('/api/ai/aurabot/observations', { headers, data });
      return { status: r.status(), body: await r.json() };
    };
  }
  for (const t of tenants) {
    for (const plan of t.jobs) {
      const r = await t.call({ op: 'start', id: plan.id, minutes: 60, checks: 5 });
      assert.equal(r.status, 200);
      const entry = r.body.data.entries.find((e) => e.conditions.includes(plan.mark));
      assert.match(entry.id, /^[0-9a-f]{32}$/);
      active.push({ tenant: t, id: entry.id, mark: plan.mark });
    }
  }
  const snapshot = () =>
    JSON.parse(
      execFileSync(
        'psql',
        [
          '-XAtq',
          database,
          '-c',
          `select json_agg(x) from (select tenant_id::text as tenant,pid,remaining,revision,state,extract(epoch from checked_at-created_at) as delay,jsonb_array_length(cases) as hits,cases->0->>'label' as title from ab_agent_analysis_monitor where pid in ('${active.map((e) => e.id).join("','")}') order by created_at) x`,
        ],
        { encoding: 'utf8' },
      ),
    );
  const queued = snapshot();
  await expect
    .poll(() => snapshot().filter((x) => x.remaining === 4).length, { timeout: 45000 })
    .toBe(10);
  const done = snapshot();
  for (const [, t] of tenants.entries()) {
    const list = await t.call({ op: 'list' });
    assert.equal(list.status, 200);
    for (const item of active) {
      const record = done.find((row) => row.pid === item.id);
      assert.equal(record.tenant, item.tenant.id);
      assert.equal(record.title, item.mark);
      assert.equal(record.hits, 1);
      assert.equal(record.revision, 1);
      assert.equal(JSON.stringify(list.body).includes(item.mark), item.tenant === t);
    }
    const other = active.find((e) => e.tenant !== t);
    assert.equal((await t.call({ op: 'stop', id: other.id, revision: 1 })).status, 403);
  }
  writeFileSync(output, JSON.stringify({ queued, done }, null, 2));
  console.log(
    'Initial backlog',
    queued.filter((q) => !q.revision).length,
    'delays',
    done.map((x) => x.delay),
  );
  assert.ok(done.at(-1).delay < 10);
} finally {
  for (const { tenant, id } of active) {
    const list = await tenant.call({ op: 'list' });
    const row = list.body.data.entries.find((e) => e.id === id);
    if (row)
      assert.equal((await tenant.call({ op: 'stop', id, revision: row.revision })).status, 200);
  }
  await b.close();
}
