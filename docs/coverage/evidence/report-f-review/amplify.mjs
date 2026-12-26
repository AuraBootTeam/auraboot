import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const req = createRequire(process.cwd() + "/package.json"),
  { request } = req("@playwright/test"),
  { Client } = req("pg");
const [config, out] = process.argv.slice(2);
for (const edition of ["oss", "enterprise"]) {
  const p = JSON.parse(readFileSync(config))[edition];
  assert(
    p.PG_DB === "rpt_freview_history_" + edition &&
      p.PG_HOST === "localhost" &&
      new URL(p.PLAYWRIGHT_BASE_URL).hostname === "localhost",
  );
  const api = await request.newContext({
    baseURL: p.PLAYWRIGHT_BASE_URL,
    storageState: p.PW_ADMIN_STORAGE_STATE,
    extraHTTPHeaders: { Referer: p.PLAYWRIGHT_BASE_URL + "/" },
  });
  const db = new Client({
    host: p.PG_HOST,
    user: p.PG_USER,
    password: p.PG_PASSWORD,
    port: +p.PG_PORT,
    database: "postgres",
  });
  await db.connect();
  const counters = async () =>
    (
      await db.query(
        `select coalesce(sum(calls),0)::float calls,coalesce(sum(total_exec_time),0)::float ms from pg_stat_statements where dbid=(select oid from pg_database where datname=$1) and query ilike 'select count(*) from ab_user_role ur%join ab_tenant_member tm%'`,
        [p.PG_DB],
      )
    ).rows[0];
  const a = [];
  for (let i = 0; i < 4; i++)
    for (const path of [
      "report-portal/stewards",
      "report-library",
      "report-datasets/queries",
      "report-datasets/business",
    ]) {
      const before = await counters(),
        start = performance.now();
      const response = await api.get("/api/" + path, { timeout: 30000 });
      const { data } = await response.json();
      assert(response.ok() && Array.isArray(data));
      const ms = Math.round(performance.now() - start),
        after = await counters();
      a.push({
        i,
        path,
        count: data.length,
        ms,
        roleChecks: after.calls - before.calls,
        roleMs: Math.round(after.ms - before.ms),
      });
      await response.dispose();
    }
  console.log(edition, a.slice(-4));
  writeFileSync(out + "/" + edition + "-roles.json", JSON.stringify(a));
  await db.end();
  await api.dispose();
}
