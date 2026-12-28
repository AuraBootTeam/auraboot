// Compare components of the exact requests at the two P95 ranks, not marginal quantiles.
const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const { priorAlerts } = require("./isolation.cjs");
function split(sample, kind) {
  const parts =
    kind === "export"
      ? { queue: sample.queue, execution: sample.execution }
      : {
          access: sample.authorize + sample.recheck,
          artifact: sample.connection + sample.query + sample.verify,
        };
  const outside = sample.ms - Object.values(parts).reduce((a, b) => a + b, 0);
  assert(Number.isFinite(outside));
  return { ms: sample.ms, ...parts, outside };
}
function tails(input, reference) {
  const bytes = fs.readFileSync(input);
  assert.equal(
    crypto.createHash("sha256").update(bytes).digest("hex"),
    reference.digest,
  );
  const rows = bytes.toString().trim().split("\n").map(JSON.parse);
  return priorAlerts().map(({ ed, level, kind, round }) => {
    const same = (x) =>
      x.kind === kind && x.level === level && x.round === round;
    const expected = reference.items.find(
      (x) => x.ed === ed && same(x),
    ).matched;
    const result = { ed, kind, level, round };
    for (const side of ["growth", "control"]) {
      const slot = ed + (side === "control" ? "C" : "");
      const samples = rows
        .filter((x) => same(x) && x.slot === slot && x.b >= 0)
        .flatMap((x) => x.samples)
        .sort((a, b) => a.ms - b.ms);
      assert.equal(samples.length, 30 * level);
      const sample = samples[Math.ceil(samples.length * 0.95) - 1];
      assert(Math.abs(sample.ms - expected[side].ms) < 0.001);
      result[side] = split(sample, kind);
    }
    result.delta = Object.fromEntries(
      Object.keys(result.growth).map((key) => [
        key,
        result.growth[key] - result.control[key],
      ]),
    );
    return result;
  });
}
module.exports = { tails, split };
if (require.main === module) {
  const [old, dir, report] = process.argv.slice(2);
  const previous = require("./results.json"),
    current = JSON.parse(fs.readFileSync(report));
  const both = {
    original: tails(old, {
      items: previous.comparisons,
      digest: previous.matchedDigest,
    }),
    current: tails(dir + "/ladder/historical.jsonl", {
      items: current.historical,
      digest: current.evidence["ladder/historical.jsonl"],
    }),
  };
  console.log(
    JSON.stringify(
      both,
      (_k, v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v),
      2,
    ),
  );
}
