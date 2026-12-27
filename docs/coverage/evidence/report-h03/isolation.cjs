// The private cluster is provisioned by the harness, never by a report request.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const slots = ["oss", "ossC", "enterprise", "enterpriseC"];
function aligned(rows) {
  for (const ed of ["oss", "enterprise"]) {
    const row = rows[ed];
    assert(
      row.jobs > 0 &&
        row.runs > 0 &&
        row.attempts > 0 &&
        row.pending === 0 &&
        row.bytes > 0,
    );
    assert.deepEqual(
      row,
      rows[ed + "C"],
      "unequal initial report populations: " + ed,
    );
  }
}
async function measure(clients) {
  const totals = {};
  for (const slot of slots) {
    const {
      rows: [row],
    } = await clients[slot].db
      .query(`select count(*)::int jobs,count(*) filter(where finished_at is null)::int pending,
 count(*) filter(where format='pdf')::int pdf,count(*) filter(where format='xlsx')::int xlsx,
 (select count(*)::int from ab_report_run) runs,(select count(*)::int from ab_report_attempt) attempts,
 (select count(*)::int from ab_role_permission) grants,
 (select count(*)::int from ab_report) reports, sum(byte_count)::float8 bytes
 from ab_report_job`);
    totals[slot] = row;
  }
  return totals;
}
function verifyProfiles(profiles) {
  for (const k of [
    "PG_DB",
    "BE_PORT",
    "PLAYWRIGHT_BASE_URL",
    "BFF_PORT",
    "PW_ADMIN_STORAGE_STATE",
    "SPRING_DATA_REDIS_PORT",
  ]) {
    const values = slots.map((s) => profiles[s][k]);
    assert(
      values.every(Boolean) && new Set(values).size === slots.length,
      "shared or missing " + k,
    );
  }
  const port = Number(profiles.oss.PG_PORT);
  assert(
    Number.isInteger(port) && port > 1024 && port <= 65535 && port !== 5432,
  );
  assert(
    slots.every(
      (s) =>
        Number(profiles[s].PG_PORT) === port &&
        profiles[s].PG_HOST === "localhost",
    ),
  );
}
async function exclusive(dir, clients) {
  verifyProfiles(Object.fromEntries(slots.map((k) => [k, clients[k].p])));
  const db = clients.oss.db;
  const {
    rows: [guard],
  } = await db.query(
    "select pg_try_advisory_lock(80720303) locked, current_setting('port') port, (pg_control_system()).system_identifier::text cluster",
  );
  assert(
    guard.locked && guard.port === clients.oss.p.PG_PORT,
    "private cluster unavailable",
  );
  const fingerprints = {};
  for (const ed of ["oss", "enterprise"]) {
    const read = (k) =>
      fs.readFileSync(dir + "/rpt_h03_" + k + "_" + ed + ".hash", "utf8");
    const data = read("history");
    assert.equal(data, read("control"));
    assert.deepEqual(
      data
        .trim()
        .split("\n")
        .map((line) => {
          assert.match(line, /^\w+ [a-f0-9]{64}$/);
          return line.split(" ")[0];
        }),
      [
        "ab_report_job",
        "ab_report_run",
        "ab_report_attempt",
        "ab_report",
        "ab_role_permission",
      ],
    );
    fingerprints[ed] = data;
  }
  const initial = await measure(clients);
  aligned(initial);
  return { initial, fingerprints, guard, cores: os.cpus().length };
}
function priorAlerts() {
  const cases = require("./results.json").comparisons.filter(
    (c) => c.matched?.relative,
  );
  assert.equal(cases.length, 7);
  return cases.map(({ ed, kind, level, round, budget }) => ({
    ed,
    kind,
    level,
    round,
    budget,
    pairs: [],
  }));
}
function verifyRun(baseline, soak, db, starts, ends) {
  assert(baseline.guard.locked && +baseline.guard.port !== 5432);
  aligned(baseline.initial);
  aligned(baseline.ready);
  for (const slot of slots) {
    const seed = baseline.initial[slot],
      ready = baseline.ready[slot];
    assert.equal(seed.jobs + 132, ready.jobs);
    assert.equal(seed.runs + 2, ready.runs);
    assert.equal(seed.attempts + 132, ready.attempts);
    assert.equal(soak[slot].jobs[0], ready.jobs);
    if (slot.endsWith("C")) assert.equal(soak[slot].jobs[1], ready.jobs);
  }
  assert(
    db[0].at <= Math.min(...starts) && db.at(-1).at >= Math.max(...ends),
    "incomplete observation window",
  );
  for (const [i, row] of db.entries()) {
    assert.equal(row.foreign, 0);
    if (i)
      assert(
        row.at > db[i - 1].at && row.at - db[i - 1].at < 15000,
        "missing observer sample",
      );
  }
}
module.exports = {
  aligned,
  measure,
  exclusive,
  verifyProfiles,
  priorAlerts,
  verifyRun,
};
