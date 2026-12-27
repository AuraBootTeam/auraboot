const {
  connect,
  sleep,
  download,
  generate,
  remove,
  monitor,
  identity,
} = require("./probe.cjs");
const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const [dir, out] = process.argv.slice(2);
async function run(slot) {
  const c = await connect(dir + "/ip/profiles", slot);
  try {
    const tag = identity(c, slot, dir),
      file = out + "/" + slot + ".jsonl";
    assert(!fs.existsSync(file));
    const write = (r) => fs.appendFileSync(file, JSON.stringify(r) + "\n");
    const prepared = process.env.H03_EXCLUSIVE
      ? JSON.parse(fs.readFileSync(dir + "/ladder/" + slot + ".json"))
      : null;
    if (prepared) assert.deepEqual(prepared.tag, tag);
    const run = prepared
      ? prepared.run
      : (await c.seal(await c.samplePid())).runId;
    const sample = prepared
      ? await c.call("jobs/" + prepared.small[0])
      : (await generate(c, run)).job;
    assert(sample.bytes > 5000 && sample.bytes < 10000);
    const history = [sample],
      start = performance.now();
    write({ tag, start: Date.now(), run, first: await monitor(c, tag.pid) });
    if (prepared) {
      const until = Date.now() + 60000;
      while (
        !["oss", "ossC", "enterprise", "enterpriseC"].every((k) =>
          fs.existsSync(out + "/" + k + ".jsonl"),
        )
      ) {
        assert(Date.now() < until);
        await sleep(100);
      }
    }
    let i = 0;
    while (true) {
      const offset = Math.round(performance.now() - start);
      const [{ job, ms }, read] = await Promise.all([
        generate(c, run),
        download(c, history[crypto.randomInt(history.length)]),
      ]);
      const check = await download(c, job);
      if (slot.endsWith("C")) await remove(c, job);
      else history.push(job);
      const metrics = i % 5 === 0 ? await monitor(c, tag.pid) : undefined;
      write({ i, offset, read, check, ms, metrics });
      if (offset >= 3600000) break;
      i++;
      await sleep(Math.max(200, i * 12000 - (performance.now() - start)));
    }
    const end = await monitor(c, tag.pid);
    assert.deepEqual(identity(c, slot, dir), tag);
    write({ end, elapsed: performance.now() - start });
    console.log(slot, i + 1, end.jobs);
  } finally {
    await c.close();
  }
}
Promise.allSettled(["oss", "ossC", "enterprise", "enterpriseC"].map(run)).then(
  (rs) => {
    for (const r of rs)
      if (r.status === "rejected") {
        console.error(r.reason);
        process.exitCode = 1;
      }
  },
);
