import { expect, type APIResponse, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { Client } from 'pg';
import { PG_CONN } from '../../helpers/environments';

export async function measureReportCost(
  info: TestInfo,
  run: (
    measure: (
      name: string,
      send: () => Promise<APIResponse>,
      check: (data: any) => void,
    ) => Promise<void>,
  ) => Promise<void>,
) {
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client({ ...PG_CONN, database: 'postgres' });
  await db.connect();
  const samples: unknown[] = [];
  // Use a different monitoring database. Never reset cluster counters, retain SQL
  // text or time the monitoring work as part of the product request.
  async function snapshot() {
    const result = await db.query<{ id: string; n: number; q: string }>(
      `select queryid::text id, calls::float8 n, lower(left(query,500)) q
       from pg_stat_statements
       where dbid=(select oid from pg_database where datname=$1)
         and toplevel and query ~* '^ *(select|insert|update|delete|with)'`,
      [PG_CONN.database],
    );
    return new Map(result.rows.map((r) => [r.id, r]));
  }
  try {
    await run(async (name, send, check) => {
      for (let i = -3; i < 30; i++) {
        const before = await snapshot();
        const start = performance.now();
        const response = await send();
        const ms = performance.now() - start;
        expect(response.status(), (await response.text()).slice(0, 150)).toBe(200);
        check((await response.json()).data);
        await response.dispose();
        if (i < 0) continue;
        const sql = [];
        let read = 0,
          write = 0,
          auth = 0,
          repeat = 0;
        for (const { id, n, q } of (await snapshot()).values()) {
          const calls = n - (before.get(id)?.n || 0);
          if (calls <= 0) continue;
          const table = q.match(/\b(?:from|update|into)\s+([a-z0-9_."]+)/)?.[1] || 'other';
          if (/^\s*(select|with)/.test(q)) {
            read += calls;
            repeat += calls - 1;
            if (/permission|role|member|policy|auth|acl|tenant_|scope/.test(table)) auth += calls;
          } else write += calls;
          sql.push({ table, id, calls });
        }
        expect(read).toBeGreaterThan(0);
        samples.push({ name, ms, read, write, auth, repeat, sql });
        writeFileSync(info.outputPath('cost.json'), JSON.stringify(samples));
      }
    });
  } finally {
    await db.end();
  }
}
