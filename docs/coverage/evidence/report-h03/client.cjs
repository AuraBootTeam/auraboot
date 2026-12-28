const req = require("node:module").createRequire(
    process.cwd() + "/package.json",
  ),
  { Client } = req("pg"),
  { request } = req("@playwright/test"),
  fs = require("fs"),
  assert = require("node:assert/strict"),
  crypto = require("crypto");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function connect(profile, slot) {
  const p = JSON.parse(fs.readFileSync(profile))[slot],
    ed = slot.replace(/C$/, "");
  assert(["oss", "enterprise"].includes(ed));
  assert.equal(
    p.PG_DB,
    "rpt_h03_" + (slot.endsWith("C") ? "control_" : "history_") + ed,
  );
  assert.equal(p.PG_HOST, "localhost");
  assert.equal(new URL(p.PLAYWRIGHT_BASE_URL).hostname, "127.0.0.1");
  const db = new Client({
    host: p.PG_HOST,
    database: p.PG_DB,
    port: Number(p.PG_PORT ?? 5432),
    user: p.PG_USER,
  });
  await db.connect();
  const api = await request.newContext({
    storageState: p.PW_ADMIN_STORAGE_STATE,
    baseURL: p.PLAYWRIGHT_BASE_URL,
    timeout: 30000,
  });
  async function call(path, method = "GET", data, status = 200) {
    const res = await api.fetch("/api/report-" + path, {
      method,
      data,
      maxRedirects: 0,
      maxRetries: 0,
      headers: {
        Origin: p.PLAYWRIGHT_BASE_URL,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    try {
      assert(
        [status].flat().includes(res.status()),
        path.split("/")[0] + " HTTP " + res.status(),
      );
      return (await res.json()).data;
    } finally {
      await res.dispose();
    }
  }
  async function finish(job) {
    const until = Date.now() + 30000;
    while (["QUEUED", "RUNNING"].includes(job.state) && Date.now() < until) {
      await sleep(120);
      job = await call("jobs/" + job.jobId);
    }
    assert.equal(job.state, "SUCCEEDED", job.state + " " + job.error);
    assert.equal(job.attempts, 1);
    return job;
  }
  async function seal(pid) {
    return finish(
      await call(
        "runs",
        "POST",
        { pid, revision: 1, parameters: {} },
        [200, 202],
      ),
    );
  }
  async function submit(run, format = "xlsx") {
    return call(
      "runs/" + run + "/exports?format=" + format,
      "POST",
      undefined,
      202,
    );
  }
  async function samplePid() {
    const r = await db.query(
      "select r.report_pid from ab_report_job j join ab_report_run r on j.run_id=r.id where j.format='xlsx' and j.byte_count between 6150 and 6200 and r.revision=1 group by 1 order by count(*) desc,1 limit 1",
    );
    return r.rows[0].report_pid;
  }
  return {
    api,
    db,
    submit,
    finish,
    call,
    seal,
    samplePid,
    p,
    close: async () => {
      await api.dispose();
      await db.end();
    },
  };
}
module.exports = { connect, sleep };
