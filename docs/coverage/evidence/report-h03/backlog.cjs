const {
  connect,
  identity,
  generate,
  download,
  remove,
  sleep,
} = require("./probe.cjs");
const fs = require("node:fs"),
  assert = require("node:assert/strict");
const [dir, out] = process.argv.slice(2);
async function burst(slot) {
  const c = await connect(dir + "/ip/profiles", slot);
  try {
    const { tag, run } = JSON.parse(
      fs.readFileSync(out + "/" + slot + ".json"),
    );
    assert.deepEqual(identity(c, slot, dir), tag);
    const start = performance.now(),
      observed = [];
    const promises = Array.from({ length: 16 }, () => generate(c, run));
    let done = false;
    const jobs = Promise.allSettled(promises).finally(() => {
      done = true;
    });
    while (!done) {
      const {
        rows: [r],
      } = await c.db.query(
        "select count(*)::int queued from ab_report_job where run_id=$1 and state in ('QUEUED','RUNNING','WAIT_RETRY')",
        [run],
      );
      observed.push(r.queued);
      await sleep(75);
    }
    const results = (await jobs).map((x) => {
      if (x.status === "rejected") throw x.reason;
      return x.value;
    });
    const drainedMs = performance.now() - start;
    assert(drainedMs <= 120000);
    const peak = Math.max(...observed);
    assert(peak > 0);
    const verified = [];
    for (const r of results) {
      const d = await download(c, r.job);
      verified.push({
        job: d.job,
        ms: r.ms,
        queue: d.queue,
        execution: d.execution,
      });
      if (slot.endsWith("C")) await remove(c, r.job);
    }
    assert.equal(new Set(verified.map((x) => x.job)).size, 16);
    console.log(slot, peak, Math.round(drainedMs));
    fs.writeFileSync(
      out + "/" + slot + "-burst.json",
      JSON.stringify({ tag, verified, peak, drainedMs }),
      { flag: "wx" },
    );
  } finally {
    await c.close();
  }
}
(async () => {
  for (const slot of ["oss", "ossC", "enterprise", "enterpriseC"])
    await burst(slot);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
