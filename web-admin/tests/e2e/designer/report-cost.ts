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
      concurrency?: number,
      rounds?: number,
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
    await run(async (name, send, check, concurrency = 1, rounds = 30) => {
      const coldMs: number[] = [],
        latency: number[] = [],
        writes: number[] = [],
        authReads: number[] = [],
        reads: number[] = [];
      for (let i = -3; i < rounds; i++) {
        const before = await snapshot();
        const batch = await Promise.all(
          Array.from({ length: concurrency }, async () => {
            const start = performance.now();
            const response = await send();
            const ms = performance.now() - start;
            expect(response.status(), (await response.text()).slice(0, 150)).toBe(200);
            check((await response.json()).data);
            await response.dispose();
            return ms;
          }),
        );
        if (i === -3) coldMs.push(...batch);
        if (i < 0) continue;
        latency.push(...batch);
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
        reads.push(read / concurrency);
        writes.push(write / concurrency);
        authReads.push(auth / concurrency);
        samples.push({ name, ms: batch[0], batch, concurrency, read, write, auth, repeat, sql });
        writeFileSync(info.outputPath('cost.json'), JSON.stringify(samples));
      }
      if (process.env.REPORT_E08 === '1') {
        const percentile = (a: number[], q: number) =>
          [...a].sort((x, y) => x - y)[Math.ceil(q * a.length) - 1];
        if (name === 'xlsx' && process.env.REPORT_G05 === '1') {
          expect(latency).toHaveLength(30 * concurrency);
          expect(percentile(latency, 0.95)).toBeLessThanOrEqual(5000);
        }
        info.annotations.push({
          type: 'report-cost',
          description: JSON.stringify({
            name: name.startsWith('D13-') ? 'preview' : name,
            concurrency,
            samples: latency.length,
            ...(process.env.REPORT_F08 === '1' ? { coldMs, warmMs: latency } : {}),
            p50: percentile(latency, 0.5),
            p95: percentile(latency, 0.95),
            reads: percentile(reads, 0.95),
            writes: percentile(writes, 0.95),
            auth: percentile(authReads, 0.95),
          }),
        });
      }
      if (name.startsWith('D13-')) {
        const p95 = (a: number[]) => a.sort((a, b) => a - b)[Math.ceil(0.95 * a.length) - 1];
        const metrics = {
          name,
          concurrency,
          samples: latency.length,
          p95Ms: p95(latency),
          p95Reads: p95(reads),
        };
        writeFileSync(info.outputPath(name + '.json'), JSON.stringify(metrics));
        expect(metrics.p95Ms).toBeLessThan(3000);
        expect(metrics.p95Reads).toBeLessThan(150);
      }
    });
  } finally {
    await db.end();
  }
}

// Run only in an isolated fixture database with a management actor.
export async function verifyPages(
  client: import('@playwright/test').APIRequestContext,
  pid: string,
  seed: () => Promise<void>,
) {
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  await db.connect();
  try {
    const inventory = async () =>
      (
        await db.query<{ pid: string }>(
          'select pid from ab_report where not deleted_flag and tenant_id=(select tenant_id from ab_report where pid=$1) order by pid',
          [pid],
        )
      ).rows.map((x) => x.pid);
    const initial = await inventory();
    expect(initial).toContain(pid);
    for (let i = initial.length; i < 2500; i++) await seed();
    const expected = await inventory();
    const actual: string[] = [];
    let cursor = '';
    do {
      const response = await client.get(
        '/api/report-portal/stewards?cursor=' + encodeURIComponent(cursor),
      );
      expect(response.status()).toBe(200);
      const rows = (await response.json()).data as { pid: string; next?: string }[];
      expect(rows.length).toBeLessThanOrEqual(50);
      actual.push(...rows.map((x) => x.pid));
      cursor = rows.at(-1)?.next ?? '';
      expect(actual.length).toBeLessThanOrEqual(expected.length);
      if (cursor) expect(rows.length).toBe(50);
    } while (cursor);
    expect(actual).toEqual(expected);
    console.log('Verified complete stewardship inventory', actual.length);
  } finally {
    await db.end();
  }
}
