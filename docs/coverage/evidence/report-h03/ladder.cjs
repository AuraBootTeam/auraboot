const {
  connect,
  sleep,
  download,
  generate,
  remove,
  identity,
} = require("./probe.cjs");
const fs = require("node:fs"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const [dir, out] = process.argv.slice(2);
const slots = ["oss", "ossC", "enterprise", "enterpriseC"];
const clients = {},
  all = [
    "small-fixed",
    "small-random",
    "large-fixed",
    "large-random",
    "export",
  ];
const write = (row) =>
  fs.appendFileSync(out + "/batches.jsonl", JSON.stringify(row) + "\n");
assert(!fs.existsSync(out + "/batches.jsonl"));
async function init(slot) {
  const c = await connect(dir + "/ip/profiles", slot);
  clients[slot] = c;
  c.tag = identity(c, slot, dir);
}
async function setup(slot) {
  const c = clients[slot];
  const pid = await c.samplePid();
  const dsl = (
    await c.db.query("select dsl::jsonb from ab_report where pid=$1", [pid])
  ).rows[0].dsl;
  const code = "H03" + crypto.randomUUID().replaceAll("-", "");
  dsl.layout.blocks = Array.from({ length: 36 }, (_, i) => ({
    ...dsl.layout.blocks[0],
    id: "table" + i,
  }));
  const large = (
    await c.call("definitions", "POST", { dsl, code, title: code })
  ).pid;
  c.run = (await c.seal(pid)).runId;
  const book = await c.seal(large);
  c.small = [];
  c.large = [];
  for (let i = 0; i < 65; i++) {
    const [a, b] = await Promise.all([
      generate(c, c.run),
      generate(c, book.runId, "pdf"),
    ]);
    assert(a.job.bytes < 10000 && a.job.bytes > 5000 && b.job.bytes > 90000);
    c.small.push(a.job);
    c.large.push(b.job);
  }
  const manifest = {
    tag: c.tag,
    run: c.run,
    small: c.small.map((x) => x.jobId),
    large: c.large.map((x) => x.jobId),
  };
  fs.writeFileSync(out + "/" + slot + ".json", JSON.stringify(manifest));
  console.log("ready", slot);
}
const p95 = (values) =>
  values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
async function trial(slot, kind, level, round, repeat) {
  const c = clients[slot];
  const [size, mode] = kind.split("-");
  const batch = [];
  let deck = [];
  for (let b = -3; b < 30; b++) {
    const requests = [];
    if (kind !== "export" && mode === "random" && deck.length < level)
      deck = c[size].slice(1);
    for (let i = 0; i < level; i++) {
      if (kind === "export") requests.push(generate(c, c.run));
      else
        requests.push(
          download(
            c,
            mode === "fixed"
              ? c[size][0]
              : deck.splice(crypto.randomInt(deck.length), 1)[0],
          ),
        );
    }
    const results = await Promise.all(requests);
    const samples =
      kind === "export"
        ? results.map(({ job, ms }) => ({
            job: job.jobId,
            ms,
            bytes: job.bytes,
            queue: job.queueMs,
            execution: job.processingMs,
          }))
        : results;
    write({ slot, kind, level, round, repeat, b, at: Date.now(), samples });
    if (b >= 0) batch.push(...samples.map((x) => x.ms));
    if (kind === "export" && slot.endsWith("C"))
      for (const r of results) await remove(c, r.job);
  }
  return p95(batch);
}
async function drain(c) {
  const start = performance.now();
  do {
    if (
      !(
        await c.db.query(
          "select 1 from ab_report_job where finished_at is null limit 1",
        )
      ).rowCount
    )
      return performance.now() - start;
    await sleep(200);
  } while (performance.now() - start < 120000);
  throw Error("QUEUE_TIMEOUT");
}
async function main() {
  await Promise.all(slots.map(init));
  const { exclusive, measure } = require("./isolation.cjs");
  const baseline = process.env.H03_EXCLUSIVE
    ? await exclusive(dir, clients)
    : null;
  await Promise.all(slots.map(setup));
  if (baseline) {
    const ready = await measure(clients);
    for (const s of slots) {
      const b = baseline.initial[s],
        r = ready[s];
      assert.equal(r.jobs, b.jobs + 132);
      assert.equal(r.attempts, b.attempts + 132);
      assert.equal(r.runs, b.runs + 2);
      assert.equal(r.pending, 0);
    }
    require("./isolation.cjs").aligned(ready);
    fs.writeFileSync(
      dir + "/baseline.json",
      JSON.stringify({ ...baseline, ready }),
      { flag: "wx" },
    );
    const until = Date.now() + 120000;
    while (!slots.every((k) => fs.existsSync(dir + "/soak/" + k + ".jsonl"))) {
      assert(Date.now() < until, "missing mixed reader");
      await sleep(100);
    }
  }
  for (const round of [1, 2, 3])
    for (const level of [1, 2, 4])
      for (const kind of all)
        for (const ed of ["oss", "enterprise"]) {
          const order = [ed, ed + "C"];
          if (round % 2) order.reverse();
          for (const repeat of [0, 1]) {
            const times = {};
            for (const slot of order)
              times[slot] = await trial(slot, kind, level, round, repeat);
            const ratio = times[ed] / times[ed + "C"];
            console.log(
              round,
              level,
              ed,
              kind,
              repeat,
              Math.round(times[ed]),
              Math.round(times[ed + "C"]),
              ratio.toFixed(2),
            );
            if (
              ratio <= 1.2 &&
              Math.max(...Object.values(times)) <=
                (kind === "export" ? 5000 : 1000)
            )
              break;
            order.reverse();
          }
        }
  const summary = {};
  for (const slot of slots) {
    const c = clients[slot];
    assert.deepEqual(identity(c, slot, dir), c.tag);
    summary[slot] = { ...c.tag, drain: await drain(c) };
  }
  fs.writeFileSync(out + "/completed.json", JSON.stringify(summary));
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const c of Object.values(clients)) await c.close();
  });
