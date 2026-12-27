// Revisit each original alert in alternating matched batches, keeping both raw trial orders.
const {
  connect,
  identity,
  generate,
  download,
  remove,
} = require("./probe.cjs");
const { compare } = require("./gate.cjs");
const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const [dir, out] = process.argv.slice(2);
const read = (f) => JSON.parse(fs.readFileSync(out + "/" + f + ".json"));
const manifest = Object.fromEntries(
  ["oss", "ossC", "enterprise", "enterpriseC"].map((k) => [k, read(k)]),
);
const mode = process.argv[4] ?? "matched";
assert(/^(matched|historical|window[1-5])$/.test(mode));
const historical = mode !== "matched";
const alerts = historical
  ? require("./isolation.cjs").priorAlerts()
  : compare(
      fs
        .readFileSync(out + "/batches.jsonl", "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse),
      manifest,
    ).filter((x) => x.pairs.length > 1);
const raw = out + "/" + mode + ".jsonl";
assert(!fs.existsSync(raw));
async function revisit(ed) {
  const slots = [ed, ed + "C"],
    clients = {};
  try {
    for (const slot of slots) {
      const c = (clients[slot] = await connect(dir + "/ip/profiles", slot));
      const m = manifest[slot];
      assert.deepEqual(identity(c, slot, dir), m.tag);
      for (const size of ["small", "large"]) {
        c[size] = [];
        for (const id of m[size]) {
          const job = await c.call("jobs/" + id);
          assert.equal(job.jobId, id);
          c[size].push(job);
        }
      }
    }
    for (const { kind, level, round } of alerts.filter((x) => x.ed === ed)) {
      const [size, mode] = kind.split("-");
      let deck = [];
      for (let b = -3; b < 30; b++) {
        if (deck.length < level)
          deck = Array.from({ length: 64 }, (_, i) => i + 1);
        const indices = Array.from({ length: level }, () =>
          mode === "fixed"
            ? 0
            : deck.splice(crypto.randomInt(deck.length), 1)[0],
        );
        for (const slot of b % 2 === 0 ? slots : [...slots].reverse()) {
          const c = clients[slot];
          const results = await Promise.all(
            indices.map((i) =>
              kind === "export"
                ? generate(c, manifest[slot].run)
                : download(c, c[size][i]),
            ),
          );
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
          fs.appendFileSync(
            raw,
            JSON.stringify({
              slot,
              level,
              kind,
              round,
              b,
              at: Date.now(),
              samples,
            }) + "\n",
          );
          if (kind === "export" && slot.endsWith("C"))
            for (const r of results) await remove(c, r.job);
        }
      }
      console.log(ed, kind, level, round);
    }
    for (const slot of slots)
      assert.deepEqual(identity(clients[slot], slot, dir), manifest[slot].tag);
  } finally {
    for (const c of Object.values(clients)) await c.close();
  }
}
(async () => {
  for (const ed of ["oss", "enterprise"]) await revisit(ed);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
