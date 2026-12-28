// Only processes spawned here can be stopped. Never accept external process IDs.
const fs = require("node:fs"),
  http = require("node:http"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const { spawn } = require("node:child_process"),
  { once } = require("node:events");
const req = require("node:module").createRequire(
    process.cwd() + "/package.json",
  ),
  { request } = req("@playwright/test"),
  { Client } = req("pg");
const { sleep } = require("./client.cjs");
const env = process.env,
  out = process.argv[2],
  ed = env.REPORT_QUALITY_EDITION;
assert(["oss", "enterprise"].includes(ed));
assert.equal(env.PG_DB, "rpt_h03_fault_" + ed);
const port = Number(env.PG_PORT ?? 5432);
assert(Number.isInteger(port) && port > 0 && port < 65536);
assert.equal(
  env.DATABASE_URL,
  "jdbc:postgresql://localhost:" + port + "/" + env.PG_DB,
);
assert.equal(env.SERVER_ADDRESS, "127.0.0.1");
assert.equal(
  env.REPORT_DELIVERY_URL,
  "http://127.0.0.1:" + env.REPORT_RECEIVER_PORT + "/receipts",
);
assert.equal(new URL(env.PLAYWRIGHT_BASE_URL).hostname, "127.0.0.1");
assert(env.FIELD_ENCRYPTION_KEY);
const jar = env.REPORT_JOURNEY_ARTIFACT;
const digest = () =>
  crypto.createHash("sha256").update(fs.readFileSync(jar)).digest("hex");
const summary = { ed, build: digest(), exits: [], keys: [], ledger: 0 };
const db = new Client({
  host: "localhost",
  port,
  database: env.PG_DB,
  user: env.PG_USER,
});
const workers = new Set();
async function until(fn, timeout = 150000) {
  const end = Date.now() + timeout;
  do {
    const found = await fn();
    if (found) return found;
    await sleep(350);
  } while (Date.now() < end);
  throw Error("Recovery timeout");
}
let launch = 0;
async function start(port = env.BE_PORT) {
  assert.equal(digest(), summary.build);
  const log = out + "/" + ed + "-" + ++launch + ".log",
    fd = fs.openSync(log, "wx", 0o600);
  const child = spawn(
    "java",
    ["-XX:ActiveProcessorCount=3", "-Xmx1200m", "-jar", jar],
    { env: { ...env, SERVER_PORT: String(port) }, stdio: ["ignore", fd, fd] },
  );
  fs.closeSync(fd);
  workers.add(child);
  await until(() => {
    assert.equal(child.exitCode, null);
    return /Started \w+Application in /.test(fs.readFileSync(log, "utf8"));
  });
  console.log(ed, "ready", launch);
  return child;
}
async function stop(child, signal) {
  assert(workers.has(child));
  const exit = once(child, "exit");
  assert(child.kill(signal));
  const [, actual] = await exit;
  if (signal === "SIGKILL") {
    assert.equal(actual, signal);
    summary.exits.push(actual);
  }
  workers.delete(child);
}
async function run() {
  const api = await request.newContext({
    storageState: env.PW_ADMIN_STORAGE_STATE,
    baseURL: env.PLAYWRIGHT_BASE_URL,
    timeout: 30000,
    extraHTTPHeaders: { Origin: env.PLAYWRIGHT_BASE_URL },
  });
  await db.connect();
  let owner, interrupted;
  const receiver = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const key = req.headers["idempotency-key"];
    if (req.url != "/receipts" || !key || JSON.parse(data).event !== key) {
      res.writeHead(400).end();
      return;
    }
    summary.keys.push(key);
    const receipt = out + "/" + ed + ".receipt";
    if (!fs.existsSync(receipt)) {
      fs.writeFileSync(receipt, key, { flag: "wx", flush: true });
      summary.ledger++;
      // Simulate a receiver that has committed before the sender records the response.
      interrupted = stop(owner, "SIGKILL");
      await interrupted;
      res.destroy();
    } else if (fs.readFileSync(receipt, "utf8") === key) {
      res
        .writeHead(409, {
          "Idempotency-Key": key,
          "Delivery-Receipt": "accepted",
        })
        .end();
    } else res.writeHead(400).end();
  });
  async function post(path, data, expected = 200, headers = {}) {
    const r = await api.post("/api/report-" + path, {
      data,
      headers: { "Idempotency-Key": crypto.randomUUID(), ...headers },
    });
    assert.equal(
      r.status(),
      expected,
      path.split("/")[0] + " HTTP " + r.status(),
    );
    return (await r.json()).data;
  }
  const row = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  try {
    receiver.listen(Number(env.REPORT_RECEIVER_PORT), "127.0.0.1");
    await once(receiver, "listening");
    owner = await start();
    const { dsl } = await row(
      "select h.dsl::jsonb from ab_report h join ab_report_run r on h.pid=r.report_pid join ab_report_job j on j.run_id=r.id where j.byte_count between 6150 and 6200 and j.format='xlsx' order by j.created_at desc limit 1",
    );
    const code = "handover" + crypto.randomUUID().replaceAll("-", "");
    const { pid } = await post("definitions", { code, title: code, dsl });
    await post("publications/" + pid, {
      action: "PUBLISH",
      expected: 0,
      revision: 1,
      role: "*",
    });
    const input = { pid, revision: 1, publication: 1, parameters: {} };
    let job;
    await db.query("begin");
    try {
      await db.query("set local idle_in_transaction_session_timeout='45s'");
      await db.query(
        "lock table mt_e2et_order in access exclusive mode nowait",
      );
      job = await post("runs", input, 202, { Prefer: "respond-async" });
      await until(
        async () =>
          await row(
            "select 1 from ab_report_job where id=$1 and state='RUNNING' and stage='COMPUTE' and fence=1",
            [job.jobId],
          ),
        30000,
      );
      await stop(owner, "SIGKILL");
    } finally {
      await db.query("rollback");
    }
    const startAt = Date.now();
    owner = await start();
    await until(() =>
      row(
        "select 1 from ab_report_job where id=$1 and state='SUCCEEDED' and fence=2",
        [job.jobId],
      ),
    );
    summary.recoveryMs = Date.now() - startAt;
    summary.attempts = (
      await db.query(
        "select outcome from ab_report_attempt where job_id=$1 order by fence",
        [job.jobId],
      )
    ).rows.map((x) => x.outcome);
    assert.deepEqual(summary.attempts, ["LEASE_LOST", "SUCCEEDED"]);
    const stale = await api.post(
      "/api/report-jobs/" + job.jobId + "/cancel?fence=1",
    );
    assert.equal(stale.status(), 409);
    summary.staleStatus = stale.status();
    const sub = await post("schedules/runtime", {
      input,
      zone: "UTC",
      format: "xlsx",
      channel: "WECOM",
      firstAt: new Date().toISOString(),
    });
    await until(() => interrupted !== undefined);
    await interrupted;
    owner = await start();
    const accepted = await until(() =>
      row(
        "select d.attempts,d.job_id from ab_report_dispatch d join ab_report_job j on j.id=d.job_id where j.subscription_id=$1 and d.state='ACCEPTED'",
        [sub],
      ),
    );
    assert.equal(accepted.attempts, 2);
    assert.equal(summary.ledger, 1);
    assert.deepEqual(summary.keys, [accepted.job_id, accepted.job_id]);
    assert.deepEqual(summary.exits, ["SIGKILL", "SIGKILL"]);
    assert.equal(
      (
        await row(
          "select count(*)::int n from ab_report_job where subscription_id=$1 and state='SUCCEEDED'",
          [sub],
        )
      ).n,
      1,
    );
    fs.writeFileSync(
      out + "/" + ed + ".json",
      JSON.stringify(summary, null, 2),
    );
  } finally {
    receiver.close();
    await api.dispose();
    await db.end();
    for (const child of workers)
      if (child.exitCode === null && !child.signalCode)
        await stop(child, "SIGTERM");
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
