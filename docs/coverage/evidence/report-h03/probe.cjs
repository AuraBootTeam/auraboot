const { connect, sleep } = require("./client.cjs");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  crypto = require("node:crypto"),
  { execFileSync } = require("node:child_process");
const stages = ["authorize", "connection", "query", "verify", "recheck"];
async function download(c, job) {
  const start = performance.now();
  const r = await c.api.get("/api/report-artifacts/" + job.jobId + "/content", {
    maxRedirects: 0,
    maxRetries: 0,
  });
  try {
    assert.equal(r.status(), 200);
    const b = await r.body(),
      read = performance.now();
    assert.equal(b.length, job.bytes);
    assert.equal(
      crypto.createHash("sha256").update(b).digest("hex"),
      job.checksum,
    );
    const done = performance.now();
    const h = r.headers();
    assert.equal(h["x-report-job"], job.jobId);
    const timing = Object.fromEntries(
      [...h["server-timing"].matchAll(/(\w+);dur=([\d.]+)/g)].map(
        ([, name, t]) => [name, Number(t)],
      ),
    );
    assert.deepEqual(Object.keys(timing), stages);
    assert.equal(job.attempts, 1);
    return {
      job: job.jobId,
      bytes: b.length,
      ms: read - start,
      client: done - read,
      ...timing,
      queue: job.queueMs,
      execution: job.processingMs,
    };
  } finally {
    await r.dispose();
  }
}
async function generate(c, run, format = "xlsx") {
  const start = performance.now();
  const job = await c.finish(await c.submit(run, format));
  return { job, ms: performance.now() - start };
}
async function remove(c, job) {
  assert(c.p.PG_DB.includes("_control_"));
  await c.db.query("begin");
  try {
    await c.db.query(
      "delete from ab_report_attempt where job_id=$1 and fence=1",
      [job.jobId],
    );
    const r = await c.db.query(
      "delete from ab_report_job where id=$1 and run_id=$2 and state='SUCCEEDED' and checksum=$3 and subscription_id is null and fence=1",
      [job.jobId, job.runId, job.checksum],
    );
    assert.equal(r.rowCount, 1);
    await c.db.query("commit");
  } catch (e) {
    await c.db.query("rollback");
    throw e;
  }
}
async function monitor(c, pid) {
  const [keys, values] = execFileSync("jstat", ["-gc", String(pid)], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((x) => x.trim().split(/\s+/));
  const mem = Object.fromEntries(keys.map((k, i) => [k, Number(values[i])]));
  const {
    rows: [row],
  } = await c.db
    .query(`select (select count(*)::int from pg_stat_activity where datname=current_database()) as connections,
 count(*)::int as jobs,count(*) filter(where finished_at is null)::int as pending,
 (select pg_database_size(current_database())::float8) as size from ab_report_job`);
  return {
    ...row,
    heapKiB: mem.S0U + mem.S1U + mem.EU + mem.OU,
    gcSeconds: mem.GCT,
  };
}
function identity(c, slot, dir) {
  const pid = Number(fs.readFileSync(dir + "/" + slot + ".pid", "utf8"));
  assert(
    execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
    }).includes("-jar " + c.p.REPORT_JOURNEY_ARTIFACT),
  );
  return {
    slot,
    pid,
    build: crypto
      .createHash("sha256")
      .update(fs.readFileSync(c.p.REPORT_JOURNEY_ARTIFACT))
      .digest("hex"),
    group: c.p.REPORT_JOURNEY_RUN,
  };
}
module.exports = {
  connect,
  sleep,
  download,
  generate,
  remove,
  monitor,
  identity,
};
