// No SQL text, parameters, credentials or filenames are written to the measurement stream.
const { Client } = require("node:module").createRequire(
  process.cwd() + "/package.json",
)("pg");
const fs = require("node:fs"),
  os = require("node:os"),
  assert = require("node:assert/strict");
const profiles = JSON.parse(fs.readFileSync(process.argv[2])),
  dir = process.argv[3];
const slots = ["oss", "ossC", "enterprise", "enterpriseC"];
const db = new Client({
  host: "localhost",
  database: "postgres",
  port: Number(profiles.oss.PG_PORT ?? 5432),
  user: profiles.oss.PG_USER,
});
const names = slots.map((slot) => {
  const name = profiles[slot].PG_DB;
  assert.equal(
    name,
    "rpt_h03_" +
      (slot.endsWith("C") ? "control_" : "history_") +
      slot.replace(/C$/, ""),
  );
  return name;
});
const query = `select datname,
 case when query like 'WITH principal AS%' then 'policy'
 when query like 'with refs as%' then 'sources'
 when query like 'select r.id,j.id,r.report_pid%' then 'metadata'
 else 'artifact' end as phase,
 sum(calls)::float8 calls,sum(total_exec_time)::float8 ms,max(max_exec_time) peak,
 sum(shared_blks_read)::float8 reads,sum(shared_blks_hit)::float8 hits
 from pg_stat_statements s join pg_database d on s.dbid=d.oid
 where d.datname=any($1) and (query like 'WITH principal AS%' or query like 'with refs as%' or
 query like 'select r.id,j.id,r.report_pid%' or query like 'select artifact from ab_report_job where tenant_id=%')
 group by 1,2`;
function cpu() {
  const ticks = os.cpus().map((c) => c.times);
  return {
    idle: ticks.reduce((n, c) => n + c.idle, 0),
    total: ticks.reduce(
      (n, c) => n + Object.values(c).reduce((a, b) => a + b, 0),
      0,
    ),
  };
}
async function main() {
  let previous = cpu();
  await db.connect();
  try {
    for (let i = 0; i < 1200; i++) {
      const at = Date.now();
      const { rows: connections } = await db.query(
        `select datname,count(*)::int connections,
 count(*) filter(where state='active' and now()-query_start>interval '250 milliseconds')::int slow,
 count(*) filter(where wait_event_type='Lock')::int locks from pg_stat_activity where datname=any($1) group by datname`,
        [names],
      );
      const row = {
        at,
        load: os.loadavg()[0],
        cores: os.cpus().length,
        connections,
      };
      if (process.env.H03_EXCLUSIVE) {
        const {
          rows: [info],
        } = await db.query(
          "select count(*)::int foreign_sessions from pg_stat_activity where backend_type='client backend' and not(datname=any($1)) and pid<>pg_backend_pid()",
          [names],
        );
        const now = cpu();
        if (now.total > previous.total)
          row.busy =
            1 - (now.idle - previous.idle) / (now.total - previous.total);
        previous = now;
        row.foreign = info.foreign_sessions;
        assert.equal(row.foreign, 0, "unrelated session on private cluster");
      }
      if (i % 6 === 0) row.sql = (await db.query(query, [names])).rows;
      fs.appendFileSync(dir + "/database.jsonl", JSON.stringify(row) + "\n");
      if (fs.existsSync(dir + "/stop-observer")) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
