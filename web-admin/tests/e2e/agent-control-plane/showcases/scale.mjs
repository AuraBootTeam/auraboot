import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Explicit fixture-only bulk load, confined to the random training app in a synthetic database.
// No DML on CRM, identity, policy, trace or configuration tables.
export function scaleBenchmark({ config, tenant, output, login, list, ask, read, insert }) {
  return async function scale() {
    assert.equal(config.isolatedSyntheticData, true);
    const [{ prefix: p }] = JSON.parse(readFileSync(process.env.AURA_BENCHMARK_APPS, 'utf8'));
    assert.match(p, /^bench_[a-f0-9]{6}$/);
    const buyer = await login('buyer');
    const tag = '规模' + Date.now().toString().slice(-7);
    for (const size of [100, 1000, 10000, 100000]) {
      const mark = tag + '组' + String(size).length;
      const subject = await insert(buyer, p, 'subject', { title: mark });
      await insert(buyer, p, 'entry', { entry_name: mark + '零', subject_id: subject, amount: 0 });
      const seed = BigInt(Date.now()) * 1000000n;
      const load = `insert into mt_${p}_entry (id,pid,tenant_id,created_by,updated_by,created_at,updated_at,${p}_subject_id,${p}_entry_name,${p}_amount)
        select ${seed}+n,lpad((${seed}+n)::text,26,'0'),tenant_id,created_by,updated_by,now(),now(),${p}_subject_id,'${mark}'||n,n%101
        from mt_${p}_entry cross join generate_series(1,${size - 1}) n where tenant_id=${tenant} and ${p}_entry_name='${mark}零' and ${p}_subject_id='${subject}'`;
      execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-d', config.database], {
        input: load + ';',
      });
      const sql = `select count(pid) n,sum(${p}_amount) total,max(${p}_amount) high from mt_${p}_entry where tenant_id=${tenant} and ${p}_subject_id='${subject}'`;
      const rows = JSON.parse(read('select row_to_json(f) from (' + sql + ') f'));
      assert.equal(rows.n, size);
      const plan = JSON.parse(read('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql));
      const id = 'size-' + size;
      writeFileSync(output + '/' + id + '-oracle.json', JSON.stringify({ sql, rows, plan }));
      const page = await list('buyer', p + '_subject', mark, await buyer.context().newPage());
      await ask(
        page,
        id,
        '请按当前列表的每个学员依次统计测验次数、得分合计和得分最大值。',
        (hit) => {
          assert.deepEqual(hit?.rows, [
            { group: mark, values: [size, rows.total, rows.high].map(String) },
          ]);
        },
      );
      await page.close();
    }
  };
}
