import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Reuse the frozen publications and the same physical rows. The first attempt is never overwritten.
export function replayBenchmark({ login, list, ask, read, output, tenant, originHeaders }) {
  async function compare() {
    const cases = JSON.parse(readFileSync(new URL('./business-benchmark.json', import.meta.url)));
    const applications = JSON.parse(readFileSync(process.env.AURA_BENCHMARK_APPS, 'utf8'));
    assert.equal(applications.length, cases.length);
    const admin = await login('admin');
    async function current() {
      const response = await (await admin.request.get('/api/llm-config?level=tenant')).json();
      assert.equal(response.code, '0');
      const enabled = response.data.filter((x) => x.enabled && x.serviceType === 'llm');
      assert.equal(enabled.length, 1);
      assert.equal(enabled[0].providerCode, 'deepseek');
      return enabled[0];
    }
    const model = await current();
    const base = JSON.parse(model.config);
    assert.equal(base.defaultModel, 'deepseek-v4-flash');
    assert.ok(base.apiKey.includes('*'));
    const pro = 'deepseek-v4-pro';
    async function change(config) {
      const { pid, configLevel, serviceType, providerCode, enabled, priority } = model;
      assert.equal(configLevel, 'tenant');
      const res = await admin.request.put('/api/llm-config/' + pid, {
        headers: originHeaders,
        data: {
          configLevel,
          serviceType,
          providerCode,
          enabled,
          priority,
          config: JSON.stringify(config),
        },
      });
      assert.equal((await res.json()).code, '0');
      assert.equal(JSON.parse((await current()).config).defaultModel, config.defaultModel);
    }
    const summary = [];
    const pages = await Promise.all([login('buyer'), login('buyer'), login('buyer')]);
    async function test(index, name, concurrency) {
      const start = Date.now();
      const id = (name === pro ? 'pro' : 'flash') + '-' + concurrency + '-' + index;
      const [, , , , question, ops] = cases[index];
      const { prefix, keyword } = applications[index];
      assert.match(prefix, /^bench_[a-f0-9]{6}$/);
      assert.match(keyword, /^验算[0-9]{7}$/);
      const metrics = ops.map((op, i) => {
        assert.ok(['sum', 'count', 'min', 'max', 'avg'].includes(op));
        return op + '(e.' + (op === 'count' ? 'pid' : prefix + '_amount') + ') m' + i;
      });
      const sql = `select s.${prefix}_title label,${metrics.join(',')} from mt_${prefix}_subject s left join mt_${prefix}_entry e on e.tenant_id=s.tenant_id and s.pid=e.${prefix}_subject_id where s.tenant_id=${tenant} and s.${prefix}_title like '${keyword}%' group by 1 order by 1`;
      const rows = JSON.parse(read('select json_agg(x) from (' + sql + ') x'));
      assert.equal(rows.length, 3);
      writeFileSync(output + '/' + id + '-oracle.json', JSON.stringify({ sql, rows }));
      const page = await list(
        'buyer',
        prefix + '_subject',
        keyword,
        await pages[index % concurrency].context().newPage(),
      );
      try {
        await ask(page, id, question, (hit, answer, scope) => {
          assert.equal(scope.keyword, keyword);
          assert.deepEqual(
            hit?.rows,
            rows.map(({ label, ...r }) => ({
              group: label,
              values: Object.values(r).map((x) => String(x ?? '—')),
            })),
          );
        });
        const { usage } = JSON.parse(readFileSync(output + '/' + id + '.json', 'utf8'));
        assert.ok(
          usage.every((x) => x.model === name),
          'effective model mismatch',
        );
        summary.push({ id, elapsed: Date.now() - start, usage, passed: true });
      } finally {
        await page.close();
      }
    }
    async function run(name, width) {
      for (let i = 0; i < cases.length; i += width) {
        const outcomes = await Promise.allSettled(
          cases.slice(i, i + width).map((_, j) => test(i + j, name, width)),
        );
        outcomes.forEach((result, j) => {
          if (result.status === 'rejected') {
            console.log('failed', i + j, result.reason.message.slice(0, 140));
            summary.push({ id: [name, width, i + j].join('-'), passed: false });
          }
        });
        writeFileSync(output + '/summary.json', JSON.stringify(summary, null, 2));
        if (outcomes.every((r) => r.status === 'rejected') && i === 0)
          throw new Error('First group failed');
      }
    }
    try {
      await change({ ...base, models: [...base.models, pro], defaultModel: pro });
      await run(pro, 3);
    } finally {
      await change(base);
      console.log('original model restored');
    }
    await run(base.defaultModel, 3);
    assert.ok(summary.every((x) => x.passed));
  }
  return compare;
}
